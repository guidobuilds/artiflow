import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  groupSuggestedOperations,
  suggestOperationsBetween,
} from "../apps/dashboard/src/doc-v2/doc-v2-suggest-edits.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

test("suggesting keeps the proposal visible across pauses and groups the full text per block", () => {
  const base = {
    doc: {
      content: [
        { type: "paragraph", attrs: { nodeId: "n1" }, content: [{ type: "text", text: "Total" }] },
        { type: "paragraph", attrs: { nodeId: "n2" }, content: [{ type: "text", text: "Nota" }] },
      ],
    },
  };
  const afterFirstPause = {
    doc: {
      content: [
        { type: "paragraph", attrs: { nodeId: "n1" }, content: [{ type: "text", text: "Total con IVA" }] },
        { type: "paragraph", attrs: { nodeId: "n2" }, content: [{ type: "text", text: "Nota" }] },
      ],
    },
  };
  const afterSecondPause = {
    doc: {
      content: [
        {
          type: "paragraph",
          attrs: { nodeId: "n1" },
          content: [{ type: "text", text: "Total con IVA y envío incluido" }],
        },
        { type: "paragraph", attrs: { nodeId: "n2" }, content: [{ type: "text", text: "Nota editada" }] },
      ],
    },
  };
  const first = suggestOperationsBetween(base, afterFirstPause);
  const second = suggestOperationsBetween(base, afterSecondPause);
  assert.ok(first !== null && second !== null);
  const firstGroups = groupSuggestedOperations(first);
  const secondGroups = groupSuggestedOperations(second);
  assert.deepEqual(
    firstGroups.map((group) => group.key),
    ["block:n1"],
  );
  assert.deepEqual(secondGroups.map((group) => group.key).sort(), ["block:n1", "block:n2"]);
  const full = secondGroups.find((group) => group.key === "block:n1");
  assert.deepEqual(full?.ops, [
    {
      op: "replace_range",
      target: { nodeId: "n1" },
      start: 0,
      end: 5,
      content: [{ type: "text", text: "Total con IVA y envío incluido" }],
    },
  ]);
  assert.equal(
    full?.ops[0]?.content && JSON.stringify(full.ops[0].content),
    JSON.stringify([{ type: "text", text: "Total con IVA y envío incluido" }]),
    "the proposal keeps the whole sentence instead of splitting after the pause",
  );

  const page = read("../apps/dashboard/src/doc-v2/doc-v2-editor-page.tsx");
  assert.match(page, /activeSuggestionsRef/);
  assert.match(page, /withdrawActiveSuggestion/);
  assert.match(page, /groupSuggestedOperations\(ops\)/);
  assert.match(page, /verdict: "withdraw"/);
  assert.match(page, /The suggestion was rejected or withdrawn, so the text returned to the saved version\./);
  assert.doesNotMatch(
    page,
    /const base = suggestBaseStateRef\.current;\s*if \(base !== null\) \{\s*suggestBaseStateRef\.current = null;/,
    "flushing a paused suggestion no longer patches the editor back to base",
  );
});
