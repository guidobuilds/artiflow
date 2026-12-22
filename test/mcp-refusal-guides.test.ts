import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { REFUSAL_CODES } from "@artiflow/contracts/refusals";
import { refusal } from "@artiflow/mcp-server/constants";
import type { McpBackend } from "@artiflow/mcp-server/ports";
import {
  REFUSAL_GUIDES,
  REFUSAL_TOPIC_PREFIX,
  refusalGuide,
  refusalTopicBody,
  refusalTopicId,
} from "@artiflow/mcp-server/refusal-guides";

import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { sceneHandlersOf } from "./helpers/scene-handlers.ts";

const ROOT = new URL("../", import.meta.url);
const DASHBOARD_ONLY = ["/scene/edit-scene.ts", "/scene/edit-frame-html.ts", "/scene/edit-refusals.ts"];
const TOOL_SOURCES = [
  "packages/mcp-server/src",
  "packages/mcp-server/src/tools",
  "apps/api/src/application/doc",
  "apps/api/src/application/scene",
  "apps/api/src/application/links",
];
const MAX_GUIDE_BODY_CHARS = 900;
const REMAPPED_REASONS: Record<string, string> = { operation_rejected: "invalid_operation" };
const REASON_CODES_CARRIED_IN_A_MESSAGE = [
  "frame_locked",
  "link_target_not_visible",
  "page_not_empty",
  "stale_block",
  "stale_suggestion",
  "suggestion_is_not_open",
  "tab_exists",
  "unknown_page",
];

const read = (path: string): string => readFileSync(new URL(path, ROOT), "utf8");
const scan = (text: string, pattern: RegExp): string[] => [...text.matchAll(pattern)].map((match) => String(match[1]));
const normalised = (codes: readonly string[]): string[] =>
  [...new Set(codes.map((code) => REMAPPED_REASONS[code] ?? code))].sort();

const toolCodes = (): string[] => {
  const files = TOOL_SOURCES.flatMap((folder) =>
    readdirSync(new URL(folder, ROOT)).map((name) => `${folder}/${name}`),
  ).filter(
    (file) =>
      file.endsWith(".ts") && !file.endsWith("/howto-topics.ts") && !DASHBOARD_ONLY.some((name) => file.endsWith(name)),
  );
  const codes = files.flatMap((file) => {
    const text = read(file);
    return [...scan(text, /refusal\(\s*"([a-z_0-9]+)"/g), ...scan(text, /error:\s*"([a-z_0-9]+)"/g)];
  });
  return normalised(codes);
};

const backendCodes = (): string[] =>
  normalised([
    ...scan(read("apps/api/src/application/documents/service.ts"), /fail\(\s*"([a-z_0-9]+)"/g),
    ...scan(read("apps/api/src/routes/assets.ts"), /code:\s*"([a-z_0-9]+)"/g),
    ...scan(read("apps/api/src/mcp/backend.ts"), /kind:\s*"([a-z_0-9]+)"/g),
    ...scan(read("apps/api/src/application/generation/handlers.ts"), /kind:\s*"([a-z_0-9]+)"/g),
  ]);

const CAPS = {
  maxArtifactBytes: 16_777_216,
  maxChunkBytes: 1_048_576,
  maxCommentBody: 2000,
  maxCommentQuote: 500,
};

const stubBackend = {
  caps: CAPS,
  documentApply: async () => ({ ok: false, kind: "invalid_operation", reason: "stale_block" }),
  selectReadRevision: async () => undefined,
  scene: sceneHandlersOf({
    selectReadRevision: async () => null,
    readDraft: async () => ({ ok: false, kind: "not_found", reason: "artifact_not_visible_to_owner" }),
  }),
} as unknown as McpBackend;

const connect = async () => {
  const claims = { userId: "user-1", scopes: ["artifacts:write", "artifacts:read"] };
  const server = createArtifactTools({
    backend: stubBackend,
    publicOrigin: "https://artifacts.example.com",
    docApply: async () => ({ ok: false, refusal: { error: "invalid_operation", message: "stale_block" } }),
  })(claims);
  const client = new Client({ name: "mcp-refusal-guides-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
  return {
    callTool: (name: string, args: Record<string, unknown>) =>
      client.callTool({ name, arguments: args }) as Promise<{ isError?: boolean; content: { text?: string }[] }>,
  };
};

const payloadOf = (result: { content: { text?: string }[] }): Record<string, unknown> =>
  JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;

test("every refusal code the tools can emit has a guide, collected from the source that emits it", () => {
  const emitted = normalised([...toolCodes(), ...backendCodes()]);
  assert.ok(emitted.length >= 30, `the collection reaches the refusal codes, got ${emitted.length}`);
  const unguided = emitted.filter((code) => refusalGuide(code) === undefined);
  assert.deepEqual(unguided, [], "every emitted refusal code has a guide");
});

test("the codes a refusal carries only in its message are guided too", () => {
  const unguided = REASON_CODES_CARRIED_IN_A_MESSAGE.filter((code) => refusalGuide(code) === undefined);
  assert.deepEqual(unguided, [], "every reason a refusal names in its message has a guide");
});

test("the guide table names each code once, explains it in short prose and keeps the topic bounded", () => {
  const codes = REFUSAL_GUIDES.map((guide) => guide.code);
  assert.deepEqual(codes, REFUSAL_CODES, "the wire list and the guides name the same codes");
  assert.equal(new Set(codes).size, codes.length, "each code appears in the table once");
  for (const guide of REFUSAL_GUIDES) {
    assert.equal(guide.code, guide.code.toLowerCase().trim(), `${guide.code} is a lowercase code`);
    for (const field of ["meaning", "when", "fix"] as const)
      assert.ok(guide[field].length > 0, `${guide.code} fills its ${field}`);
    const body = refusalTopicBody(guide);
    assert.ok(body.startsWith(`${guide.code}: `), `${guide.code} opens with the code it explains`);
    assert.ok(
      body.length <= MAX_GUIDE_BODY_CHARS,
      `${guide.code} keeps its guide under ${MAX_GUIDE_BODY_CHARS} characters, got ${body.length}`,
    );
  }
});

test("howto answers refusal.<code> for every guide, and refuses an unknown code with the hint to pass one", async () => {
  const { callTool } = await connect();
  for (const guide of REFUSAL_GUIDES) {
    const answered = await callTool("howto", { topic: refusalTopicId(guide.code) });
    assert.equal(answered.isError ?? false, false, `refusal.${guide.code} answers without an error`);
    const body = payloadOf(answered);
    assert.equal(body.id, refusalTopicId(guide.code), "the answer names the guide it answered");
    assert.equal(body.body, refusalTopicBody(guide), "the answer is the guide body");
  }

  const listed = payloadOf(await callTool("howto", {}));
  const listedIds = (listed.topics as { id: string }[]).map((topic) => topic.id);
  assert.ok(
    listedIds.some((id) => id.startsWith(REFUSAL_TOPIC_PREFIX)),
    "the listing explains the refusal.<code> topic without listing every code",
  );

  for (const topic of ["refusal.not_a_code", "not-a-topic"]) {
    const refused = await callTool("howto", { topic });
    assert.equal(refused.isError, true, `${topic} is refused`);
    const body = payloadOf(refused);
    assert.equal(body.error, "unknown_topic", "the refusal names its kind");
    assert.equal(typeof body.hint, "string", "the refusal says how to ask for a guide");
    assert.match(String(body.hint), /refusal\.<code>/, "the hint names the refusal.<code> shape");
    assert.equal(body.guide, refusalTopicId("unknown_topic"), "the refusal carries its own guide");
  }
});

test("a refusal points at the most specific guide it names, and carries none when no code is documented", () => {
  const specific = payloadOf(refusal("invalid_operation", "stale_block"));
  assert.equal(specific.guide, refusalTopicId("stale_block"), "a documented reason wins over the kind");

  const byKind = payloadOf(refusal("validation", "the block index and the draft text disagree"));
  assert.equal(byKind.guide, refusalTopicId("validation"), "a prose message falls back to the kind");

  const unguided = payloadOf(refusal("mystery", "mystery_reason"));
  assert.equal("guide" in unguided, false, "a code the table does not document carries no dangling pointer");
});

test("a refusal from each tool family carries a guide that howto answers", async () => {
  const { callTool } = await connect();
  const refusals = {
    documents: await callTool("document_apply", {
      artifactId: "3f6a1c62-6b7e-4a45-9f2b-2d3a1c0e5b71",
      baseSeq: 4,
      idempotencyKey: "batch-1",
      ops: [{ op: "append_blocks", text: "A paragraph.\n" }],
    }),
    scenes: await callTool("scene_outline", { artifactId: "3f6a1c62-6b7e-4a45-9f2b-2d3a1c0e5b71" }),
    howto: await callTool("howto", { topic: "not-a-topic" }),
  };
  for (const [family, result] of Object.entries(refusals)) {
    assert.equal(result.isError, true, `the ${family} call is refused`);
    const body = payloadOf(result);
    const guide = String(body.guide);
    assert.ok(guide.startsWith(REFUSAL_TOPIC_PREFIX), `the ${family} refusal carries a guide topic`);
    const answered = await callTool("howto", { topic: guide });
    assert.equal(answered.isError ?? false, false, `howto answers the guide the ${family} refusal named`);
    assert.equal(payloadOf(answered).id, guide, "the guide answers the id the refusal carried");
  }

  const documentRefusal = payloadOf(refusals.documents);
  assert.equal(documentRefusal.guide, refusalTopicId("stale_block"), "the batch names the reason it refused");
  assert.equal(documentRefusal.error, "invalid_operation", "the kind stays the one the batch reports");
  assert.ok(
    documentRefusal.recovery !== undefined,
    "a refusal a later read can recover from still carries the way forward",
  );
});
