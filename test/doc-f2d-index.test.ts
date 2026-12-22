import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import type { DocState } from "@artiflow/domain/doc";
import { insertBlockAfter, insertIndexAfter } from "../apps/dashboard/src/doc/doc-actions.ts";
import { docEditorSource } from "./helpers/doc-source.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const id = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const stateOf = (content: unknown[]) =>
  ({
    formatVersion: 2 as const,
    kind: "doc" as const,
    doc: { type: "doc" as const, attrs: { schemaVersion: 1 as const }, content },
  }) as unknown as DocState;
const paragraph = (value: number, text: string) => ({
  type: "paragraph",
  attrs: { nodeId: id(value) },
  content: text === "" ? [] : [{ type: "text", text }],
});

test("inserting an index always lands an editable paragraph below it and returns that focus target", () => {
  const base = stateOf([
    { type: "heading", attrs: { nodeId: id(1), level: 1 }, content: [{ type: "text", text: "Título" }] },
    paragraph(2, "Cuerpo"),
  ]);
  const inserted = insertBlockAfter(base, id(2), "index", { replaceEmpty: true });
  assert.equal(inserted.ok, true);
  if (!inserted.ok) return;
  const blocks = inserted.value.doc.content as Array<{ type: string; attrs?: { nodeId?: string; index?: unknown } }>;
  const indexPosition = blocks.findIndex((block) => block.type === "bulletList" && block.attrs?.index !== undefined);
  assert.notEqual(indexPosition, -1, "the index block is present");
  const below = blocks[indexPosition + 1];
  assert.equal(below?.type, "paragraph", "an editable paragraph sits below the index");
  assert.equal(inserted.focusNodeId, below?.attrs?.nodeId, "focus targets the paragraph below, not the index");
  assert.notEqual(inserted.focusNodeId, inserted.newNodeId, "the index itself is not focused");
  assert.equal(inserted.newNodeId, blocks[indexPosition]?.attrs?.nodeId);

  const empty = stateOf([paragraph(1, ""), paragraph(2, "Siguiente")]);
  const replaced = insertBlockAfter(empty, id(1), "index", { replaceEmpty: true });
  assert.equal(replaced.ok, true);
  if (!replaced.ok) return;
  const replacedBlocks = replaced.value.doc.content as Array<{ type: string; attrs?: { nodeId?: string } }>;
  assert.equal(replacedBlocks[0]?.type, "bulletList");
  assert.equal(replacedBlocks[1]?.type, "paragraph");
  assert.equal(replaced.focusNodeId, replacedBlocks[1]?.attrs?.nodeId);

  const explicit = insertIndexAfter(base, id(2), { levels: [1, 2], scope: "tab" }, { tabId: "main" });
  assert.equal(explicit.ok, true);
  if (explicit.ok)
    assert.equal(
      explicit.focusNodeId,
      (explicit.value.doc.content as Array<{ attrs?: { nodeId?: string } }>)[3]?.attrs?.nodeId,
    );

  const actions = read("../apps/dashboard/src/doc/doc-actions.ts");
  const page = docEditorSource();
  const extensions = read("../apps/dashboard/src/doc/doc-extensions.ts");
  assert.match(actions, /if \(kind === "index"\) \{\s*return insertIndexAfter\(/);
  assert.match(page, /isIndexBlockNode\(node\)/);
  assert.match(page, /nearestEditableTextblock\(/);
  assert.match(page, /indexEditBlocked/);
  assert.match(page, /The table of contents is generated and cannot be edited/);
  assert.match(page, /window\.requestAnimationFrame\(\(\) => \{[\s\S]*?focusBlockById\(latest, focusId\)/);
  assert.match(extensions, /DocIndexLock = Extension\.create<\{ onEditBlocked\?: \(\) => void \}>/);
  assert.match(extensions, /onEditBlocked\?\.\(\)/);
});
