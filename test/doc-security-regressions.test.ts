import assert from "node:assert/strict";
import { test } from "node:test";

import { validateDocState } from "@artiflow/domain/doc";
import { displayName } from "@artiflow/plugin-core/associations";
import { tableCopyText } from "../apps/dashboard/src/document/doc-table-actions.ts";

const id = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

test("first-heading names handle long whitespace and closing hashes in linear time", () => {
  const tabs = "\t".repeat(20_000);
  assert.equal(displayName({ kind: "doc", text: `# Title${tabs}x` }), "Title x");
  assert.equal(displayName({ kind: "doc", text: `#${tabs}` }), undefined);
  assert.equal(displayName({ kind: "doc", text: "##  Closing hashes ###   " }), "Closing hashes");
  assert.equal(displayName({ kind: "doc", text: "#\t##\t" }), "##");
  assert.equal(displayName({ kind: "doc", text: "####### Too many" }), undefined);
});

test("markdown table copy escapes backslashes before pipes", () => {
  const validated = validateDocState({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "table",
          attrs: {
            nodeId: id(1),
            columns: [{ key: "item", label: "Item", type: "text", formula: null }],
          },
          content: [
            {
              type: "tableRow",
              attrs: { nodeId: id(2) },
              content: [
                {
                  type: "tableHeader",
                  attrs: { nodeId: id(3) },
                  content: [
                    {
                      type: "paragraph",
                      attrs: { nodeId: id(4) },
                      content: [{ type: "text", text: "Item" }],
                    },
                  ],
                },
              ],
            },
            {
              type: "tableRow",
              attrs: { nodeId: id(5) },
              content: [
                {
                  type: "tableCell",
                  attrs: { nodeId: id(6) },
                  content: [
                    {
                      type: "paragraph",
                      attrs: { nodeId: id(7) },
                      content: [{ type: "text", text: "a\\b|c" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  });
  assert.equal(validated.ok, true);
  if (!validated.ok) return;
  assert.equal(tableCopyText(validated.value, id(6), "markdown"), "| Item |\n| --- |\n| a\\\\b\\|c |");
});
