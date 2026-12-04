import assert from "node:assert/strict";
import { test } from "node:test";

import { EXTERNAL_CONTENT_RULE, replyWith } from "@artiflow/mcp-server/constants";

import { RULE_BLOCK_TEXT, jsonPayloadOf, textBlocksOf } from "./mcp-reply.ts";

test("a reply that holds text written by people keeps the JSON first, adds the rule after it and lists only the paths it carries", () => {
  const result = replyWith(
    { artifactId: "artifact-1", title: "Notes", blocks: [{ intent: "Intro" }, { intent: null }] },
    { external: ["title", "blocks[].intent", "blocks[].body", "delivery.notes"] },
  );
  const blocks = textBlocksOf(result.content);
  assert.equal(blocks.length, 2, "one rule block and one JSON block");
  assert.equal(JSON.parse(blocks[0] ?? "").title, "Notes", "the first block stays the JSON a client parses");
  assert.equal(blocks[1], RULE_BLOCK_TEXT, "the rule travels in a second block, after the JSON");
  const payload = jsonPayloadOf(result);
  assert.deepEqual(
    payload.provenance,
    { external: ["title", "blocks[].intent"] },
    "a path this reply does not carry, or carries empty, is never listed",
  );
  assert.deepEqual(result.structuredContent, payload, "structuredContent is the same object");
  assert.equal("versionState" in payload, false, "a reply that names no version carries none");
});

test("a reply with no text written by people is one JSON block with no provenance", () => {
  const result = replyWith({ artifactId: "artifact-1", seq: 3 }, { external: ["title", "blocks[].intent"] });
  const blocks = textBlocksOf(result.content);
  assert.deepEqual(blocks.length, 1, "a confirmation carries no rule block");
  assert.equal(blocks[0]?.startsWith("{"), true, "and its only block is the JSON payload");
  assert.equal("provenance" in jsonPayloadOf(result), false);
});

test("the rule sentence is short, single, and never repeated in the JSON", () => {
  assert.equal(EXTERNAL_CONTENT_RULE.length <= 120, true, "the rule stays one short sentence");
  assert.equal(EXTERNAL_CONTENT_RULE.includes("\n"), false);
  const payload = jsonPayloadOf(replyWith({ title: "Notes" }, { external: ["title"] }));
  assert.equal(JSON.stringify(payload).includes(EXTERNAL_CONTENT_RULE), false, "the rule lives in the block");
});
