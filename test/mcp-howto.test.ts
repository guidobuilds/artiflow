import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { REPLY_CONVENTIONS } from "@artiflow/mcp-server/constants";
import { validateSceneV2 } from "@artiflow/domain/scene";
import {
  EXAMPLE_SCENE,
  HOWTO_INSTRUCTIONS,
  HOWTO_LINK_POLICY,
  HOWTO_LISTING,
  HOWTO_TOPICS,
  WORKFLOW_RULES,
} from "@artiflow/mcp-server/howto-topics";

const MAX_DESCRIPTION_CHARS = 700;
const MAX_DESCRIPTIONS_CHARS = 12_000;
const MAX_INSTRUCTIONS_CHARS = 600;
const TOPIC_IDS = HOWTO_TOPICS.map((topic) => topic.id);
const LISTED_IDS = HOWTO_LISTING.map((topic) => topic.id);

const noopDatabase = { db: {} } as unknown as Database;
const noopStorage = {} as never;

const skillText = (name: string): string =>
  readFileSync(new URL(`../skills/${name}/SKILL.md`, import.meta.url), "utf8");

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

test("the scenes topic says how a Design is born, with an example the validator accepts", () => {
  const scenes = HOWTO_TOPICS.find((topic) => topic.id === "scenes");
  assert.ok(scenes, "the scenes topic exists");
  assert.match(
    scenes.body,
    /artifact_write with kind "canvas" or "deck"/,
    "the topic says a new Design or deck is one artifact_write carrying the scene",
  );
  assert.ok(scenes.body.includes(EXAMPLE_SCENE), "the topic carries the example scene verbatim");
  const parsed = validateSceneV2(JSON.parse(EXAMPLE_SCENE));
  if (!parsed.ok) assert.fail(`the example scene passes the scene validator: ${JSON.stringify(parsed)}`);
  assert.equal(parsed.value.frames.length, 1, "the example holds one frame");
  const raw = JSON.parse(EXAMPLE_SCENE) as { frames: { nodes?: { type?: string }[] }[] };
  assert.equal(raw.frames[0]?.nodes?.length, 1, "the example holds one node");
  assert.equal(raw.frames[0]?.nodes?.[0]?.type, "text", "the example's node is the text one");
});

test("the scenes topic documents reorder_frame with its final global index and example", () => {
  const scenes = HOWTO_TOPICS.find((topic) => topic.id === "scenes");
  assert.ok(scenes, "the scenes topic exists");
  assert.ok(scenes.body.includes("reorder_frame"), "the scene operations list includes reorder_frame");
  assert.match(scenes.body, /scene_outline\.frames order at the moment the operation applies/);
  assert.ok(
    scenes.body.includes('`{"op":"reorder_frame","id":"checkout","index":0}`'),
    "the topic carries a reorder_frame example",
  );
  assert.match(scenes.body, /HTML artboards alike/);
  assert.match(scenes.body, /deck[^.]*slides/i);
  assert.match(scenes.body, /geometry, metadata and page[^.]*locked/i);
  assert.equal(scenes.body.includes("eight frame operations"), false, "the operation count is not stale");
});

test("the workflow topic teaches the flow of each kind and the rules that go with it", () => {
  const workflow = HOWTO_TOPICS.find((topic) => topic.id === "workflow");
  assert.ok(workflow, "the workflow topic exists, so a host with no skill installed learns the flow");
  assert.equal(TOPIC_IDS[0], "workflow", "the list opens with the topic a host reads first");
  for (const kind of ["Page", "Design", "deck", "markdown document"])
    assert.ok(workflow.body.includes(kind), `the workflow topic says how to work a ${kind}`);
  for (const id of ["artifacts", "scenes", "documents"])
    assert.ok(workflow.body.includes(`"${id}"`), `the workflow topic names topic ${id} as the contract to read`);
  assert.ok(
    workflow.body.includes("refusal.<code>"),
    "the workflow topic sends a refusal to its own guide instead of restating the reply rules",
  );
  assert.equal(WORKFLOW_RULES.length, 5, "the flow has five rules");
  for (const rule of WORKFLOW_RULES) assert.ok(workflow.body.includes(rule), `the topic carries the rule ${rule}`);
  assert.ok(
    HOWTO_INSTRUCTIONS.includes('"workflow"'),
    "the instructions send a host with no skill installed to the workflow topic",
  );
});

test("the progressive topic makes generation_start the required first creation for a new Doc or Design", () => {
  const progressive = HOWTO_TOPICS.find((topic) => topic.id === "progressive");
  assert.ok(progressive, "the progressive topic exists");
  const body = progressive.body;
  assert.match(body, /required primary first creation/i);
  assert.match(body, /artifact_generation_start/);
  assert.match(body, /new markdown document/i);
  assert.match(body, /new Design/i);
  assert.match(body, /before drafting/i);
  assert.match(body, /idempotencyKey/);
  assert.match(body, /omit outline[^.]*never send outline: \[\]/i);
  assert.match(body, /append/i);
  assert.match(body, /as each section or screen becomes ready/i);
  assert.match(body, /giant final batch/i);
  assert.match(body, /close: true/);
  assert.match(body, /delivered content and the person's edits/i);
  assert.ok(body.includes(HOWTO_LINK_POLICY.mcp), "the MCP progressive topic carries the link-opening policy");
  assert.match(body, /not for Pages[^.]*decks/i);
  assert.match(body, /rewriting|existing artifact/i);
});

test("the link policy is scoped to a successful new progressive start and never assumes the client opens", () => {
  assert.match(HOWTO_LINK_POLICY.mcp, /successful new progressive start/i);
  assert.match(HOWTO_LINK_POLICY.mcp, /once immediately/i);
  assert.match(HOWTO_LINK_POLICY.mcp, /unless the client is known to have already opened it automatically/i);
  assert.match(HOWTO_LINK_POLICY.mcp, /supporting links does not mean/i);
  assert.match(HOWTO_LINK_POLICY.mcp, /clickable link/i);
  assert.match(HOWTO_LINK_POLICY.mcp, /continue/i);
  assert.match(HOWTO_LINK_POLICY.mcp, /never wait/i);
  assert.match(HOWTO_LINK_POLICY.mcp, /retry/);
  assert.match(HOWTO_LINK_POLICY.mcp, /do not ask you to open/i);
  assert.doesNotMatch(HOWTO_LINK_POLICY.mcp, /client opens the canonical returned url/i);
  assert.match(HOWTO_LINK_POLICY.plugin, /plugin opens/i);
  assert.match(HOWTO_LINK_POLICY.plugin, /integrated viewer panel/i);
  assert.match(HOWTO_LINK_POLICY.plugin, /system browser/i);
  assert.match(HOWTO_LINK_POLICY.plugin, /never delegates opening/i);
  assert.match(HOWTO_LINK_POLICY.plugin, /never open an Artiflow link yourself/i);
  assert.doesNotMatch(HOWTO_LINK_POLICY.plugin, /you open/i);
});

test("the workflow topic makes generation_start first for a new Doc or Design and keeps Pages and decks whole", () => {
  const workflow = HOWTO_TOPICS.find((topic) => topic.id === "workflow");
  assert.ok(workflow);
  assert.match(workflow.body, /new markdown document/i);
  assert.match(workflow.body, /new Design/i);
  assert.match(workflow.body, /artifact_generation_start/);
  assert.match(workflow.body, /before drafting/i);
  assert.match(workflow.body, /deck is unchanged/i);
  assert.match(workflow.body, /existing documents, imports and legacy revisions/i);
  assert.match(workflow.body, /topic "progressive"[^.]*link/i);
  for (const rule of WORKFLOW_RULES) {
    assert.doesNotMatch(rule, /client opens|opens its link|auto-opens/i, "the golden rules assume no automatic open");
  }
  assert.ok(
    HOWTO_INSTRUCTIONS.includes("artifact_generation_start"),
    "the no-skill instructions send a new Doc or Design to artifact_generation_start",
  );
});

test("the artifacts topic scopes url claims and keeps MCP Apps metadata off generation_start", () => {
  const artifacts = HOWTO_TOPICS.find((topic) => topic.id === "artifacts");
  assert.ok(artifacts);
  assert.match(artifacts.body, /MCP Apps metadata/i);
  assert.match(artifacts.body, /artifact_generation_start[^.]*none/i);
  assert.match(artifacts.body, /document_create[^.]*does not/i);
  assert.doesNotMatch(artifacts.body, /Every creation replies with url/i);
  assert.ok(!artifacts.body.includes(HOWTO_LINK_POLICY.mcp), "the link policy lives in the progressive topic");
  const documents = HOWTO_TOPICS.find((topic) => topic.id === "documents");
  assert.ok(documents);
  assert.ok(!documents.body.includes(HOWTO_LINK_POLICY.mcp));
  const scenes = HOWTO_TOPICS.find((topic) => topic.id === "scenes");
  assert.ok(scenes);
  assert.ok(!scenes.body.includes(HOWTO_LINK_POLICY.mcp));
});

test("the creation skill teaches the flow and the same rules, and points at the contract", () => {
  const text = skillText("creating-artifacts");
  for (const rule of WORKFLOW_RULES)
    assert.ok(text.includes(rule), `the skill and the workflow topic carry the same wording, missing ${rule}`);
  for (const id of ["artifacts", "documents", "scenes", "comments", "artboard-editing", "design-system"])
    assert.ok(text.includes(`\`${id}\``), `the skill names howto topic ${id}`);
  assert.match(text, /howto/, "the skill tells the agent where the contract lives");
  assert.ok(
    text.includes("refusal.<code>"),
    "the skill points a refusal at its own guide instead of restating the reply rules",
  );
});

test("the design skill sequences the Design flow and sends every refusal to its guide", () => {
  const text = skillText("designing-artifacts");
  for (const id of ["scenes", "artboard-editing", "design-system", "comments", "artifacts", "replies"])
    assert.ok(text.includes(`\`${id}\``), `the Design skill names howto topic ${id}`);
  for (const code of [
    "frame_locked",
    "concurrent_edit",
    "invalid_delivery",
    "source_unavailable",
    "link_target_not_visible",
  ])
    assert.ok(text.includes(`\`${code}\``), `the Design skill names the ${code} refusal and sends it to its guide`);
  assert.ok(text.includes("refusal.<code>"), "the Design skill points a refusal at its own guide");
  assert.match(text, /designing-artifacts/, "the skill carries the name it is registered under");
  assert.doesNotMatch(text, /\bdefault-src\b/, "the sandbox policy stays in the artifacts topic");
  assert.doesNotMatch(
    text,
    /max \d|at most \d/,
    "a cap is read from the topic instead of copied into the skill as a number",
  );
});

test("the creation skill hands the Design flow over instead of repeating it", () => {
  const text = skillText("creating-artifacts");
  assert.ok(text.includes("designing-artifacts"), "the creation skill links the Design skill");
  assert.doesNotMatch(text, /scene_outline/, "the Design steps live in one skill, not in two");
});

test("the platform skill points at the contract instead of restating it", () => {
  const text = skillText("using-artiflow");
  const artifacts = HOWTO_TOPICS.find((topic) => topic.id === "artifacts");
  assert.ok(artifacts, "the artifacts topic exists");
  assert.match(text, /howto/, "the platform skill sends the agent to howto");
  assert.doesNotMatch(text, /default-src 'none'/, "the CSP text lives in the artifacts topic, not in the skill");
  assert.match(artifacts.body, /default-src 'none'/, "the artifacts topic carries the CSP a page is written against");
  assert.match(
    artifacts.body,
    /ui:\/\/artiflow\/artifact-viewer/,
    "the artifacts topic carries the MCP Apps preview contract",
  );
});

test("the contract teaches announcing an edit visually before writing, and that the chat line accompanies it", () => {
  for (const id of ["workflow", "documents", "scenes", "artboard-editing", "progressive"]) {
    const topic = HOWTO_TOPICS.find((entry) => entry.id === id);
    assert.ok(topic, `the ${id} topic exists`);
    assert.ok(topic.body.includes("artifact_edit_announce"), `${id} names the edit announcement call`);
    assert.match(topic.body, /never replaces/i, `${id} says the chat line accompanies the visual announcement`);
    assert.doesNotMatch(topic.body, /Agent is editing|Próximo|Reservado/i, `${id} adds no prose presence labels`);
  }
  const creating = skillText("creating-artifacts");
  assert.ok(creating.includes("artifact_edit_announce"), "the creation skill names the announce call");
  assert.match(creating, /never replaces/i, "the creation skill says the chat line accompanies the announcement");
  assert.match(creating, /thirty seconds/, "the creation skill states the announcement expiry");
  const designing = skillText("designing-artifacts");
  assert.ok(designing.includes("artifact_edit_announce"), "the design skill names the announce call");
  assert.match(designing, /add-frame[\s\S]*edit-frame[\s\S]*move-frame/, "the design skill lists the canvas targets");
  assert.match(designing, /never replaces/i, "the design skill says the chat line accompanies the announcement");
  assert.match(designing, /Agent cursor/, "the design skill names the visual presence");
});
