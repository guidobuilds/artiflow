import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DOC_V2_FORMAT_VERSION,
  DOC_V2_KIND,
  DOC_V2_SCHEMA_VERSION,
  validateDocV2State,
  type DocV2State,
} from "@artiflow/domain/doc-v2";
import {
  cloneDocV2WithFreshIds,
  createDocV2IndexBlock,
  docV2IndexEntries,
  refreshDocV2IndexBlocks,
  docV2InternalRefStates,
  docV2Outline,
  docV2Section,
  docV2SectionMoveOperations,
  docV2Sections,
  moveDocV2Section,
  replaceAllDocV2,
  replaceAllDocV2Tabs,
  searchDocV2,
} from "@artiflow/domain/doc-v2-navigation";
import { editorJsonToDocV2State, docV2StateToEditorJson } from "@artiflow/domain/doc-v2-editor";
import { applyDocV2Operations } from "@artiflow/domain/doc-v2-operations";
import { renderDocV2Reading } from "@artiflow/domain/doc-v2-render";

const id = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const okState = (content: unknown[]): DocV2State => {
  const validated = validateDocV2State({
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: DOC_V2_KIND,
    doc: { type: "doc", attrs: { schemaVersion: DOC_V2_SCHEMA_VERSION }, content },
  });
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid state");
  return validated.value;
};

const heading = (nodeId: string, level: number, text: string) => ({
  type: "heading",
  attrs: { nodeId, level },
  content: text === "" ? [] : [{ type: "text", text }],
});

const paragraph = (nodeId: string, text: string, marks?: Array<{ type: string; attrs?: Record<string, unknown> }>) => ({
  type: "paragraph",
  attrs: { nodeId },
  content: text === "" ? [] : [{ type: "text", text, ...(marks === undefined ? {} : { marks }) }],
});

const indexBlock = (nodeId: string, levels: number[], scope: "tab" | "document") => ({
  type: "bulletList",
  attrs: { nodeId, index: { levels, scope } },
  content: [
    {
      type: "listItem",
      attrs: { nodeId: id(999) },
      content: [{ type: "paragraph", attrs: { nodeId: id(998) }, content: [] }],
    },
  ],
});

const sampleState = (): DocV2State =>
  okState([
    heading(id(1), 1, "Doc title"),
    paragraph(id(2), "Intro text"),
    heading(id(3), 2, "First section"),
    paragraph(id(4), "Alpha body"),
    heading(id(5), 3, "Subsection"),
    paragraph(id(6), "Alpha detail"),
    heading(id(7), 2, "Second section"),
    paragraph(id(8), "Beta body"),
  ]);

test("outline lists headings in document order with stable node ids and paths", () => {
  const outline = docV2Outline(sampleState());
  assert.deepEqual(
    outline.map((entry) => [entry.nodeId, entry.level, entry.title, entry.topLevelIndex]),
    [
      [id(1), 1, "Doc title", 0],
      [id(3), 2, "First section", 2],
      [id(5), 3, "Subsection", 4],
      [id(7), 2, "Second section", 6],
    ],
  );
  assert.deepEqual([...outline[3]!.path], [6]);
});

test("sections cover a heading plus its body and nested subsections until the next peer heading", () => {
  const sections = docV2Sections(sampleState());
  assert.deepEqual(
    sections.map((section) => [section.headingNodeId, section.level, section.startIndex, section.endIndex]),
    [
      [id(1), 1, 0, 8],
      [id(3), 2, 2, 6],
      [id(5), 3, 4, 6],
      [id(7), 2, 6, 8],
    ],
  );
  assert.deepEqual([...docV2Section(sampleState(), id(3))!.blockNodeIds], [id(3), id(4), id(5), id(6)]);
});

test("moving a complete section swaps it with its neighbour and preserves every node id and anchor", () => {
  const state = sampleState();
  const anchors = [
    { id: "anchor-1", type: "comment" as const, tabId: "main", target: { kind: "node" as const, nodeId: id(7) } },
    {
      id: "anchor-2",
      type: "suggestion" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: id(4), start: 0, end: 5 },
    },
  ];
  const down = moveDocV2Section(state, id(3), "down", { tabId: "main", anchors });
  assert.equal(down.ok, true, down.ok ? "" : down.reason);
  if (!down.ok) return;
  assert.deepEqual(
    down.value.doc.content.map((node) => node.attrs.nodeId),
    [id(1), id(2), id(7), id(8), id(3), id(4), id(5), id(6)],
  );
  const replay = docV2SectionMoveOperations(state, id(3), "down");
  assert.equal(replay.ok, true);
  if (!replay.ok) return;
  assert.ok(replay.operations.length > 0);
  const applied = applyDocV2Operations(state, replay.operations, { tabId: "main", anchors });
  assert.equal(applied.ok, true);
  if (applied.ok) assert.deepEqual(applied.value.anchors, anchors);
  assert.deepEqual(moveDocV2Section(down.value, id(3), "up", { tabId: "main" }).ok, true);
  assert.equal(docV2Section(down.value, id(5))?.title, "Subsection", "nested subsection moves with its parent");
  assert.equal(moveDocV2Section(state, id(3), "up").ok, false, "first sibling cannot move above its parent section");
  assert.equal(moveDocV2Section(down.value, id(5), "down").ok, false, "only child has no sibling to swap with");
});

test("moving at the section boundary refuses without touching the document", () => {
  const state = sampleState();
  const result = moveDocV2Section(state, id(1), "up");
  assert.deepEqual(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "section_boundary");
  const missing = moveDocV2Section(state, id(77), "down");
  assert.equal(missing.ok, false);
});

test("index config is validated, preserved through the editor round-trip and lists filtered headings", () => {
  const config = { levels: [1, 2], scope: "document" as const };
  const state = okState([
    heading(id(1), 1, "Title"),
    indexBlock(id(20), [1, 2], "document"),
    heading(id(3), 2, "Part"),
  ]);
  const entries = docV2IndexEntries(state, config, { tabId: "main" });
  assert.deepEqual(
    entries.map((entry) => [entry.nodeId, entry.level, entry.title, entry.tabId]),
    [
      [id(1), 1, "Title", "main"],
      [id(3), 2, "Part", "main"],
    ],
  );
  const other = okState([heading(id(30), 1, "Other tab"), heading(id(31), 3, "Skipped level")]);
  const across = docV2IndexEntries(state, config, {
    tabId: "main",
    tabs: [
      { tabId: "main", state },
      { tabId: "notes", state: other },
    ],
  });
  assert.deepEqual(
    across.map((entry) => [entry.nodeId, entry.tabId]),
    [
      [id(1), "main"],
      [id(3), "main"],
      [id(30), "notes"],
    ],
  );

  const roundtrip = editorJsonToDocV2State(docV2StateToEditorJson(state), { mintNodeId: () => id(500) });
  assert.equal(roundtrip.ok, true);
  if (roundtrip.ok) {
    const list = roundtrip.value.doc.content[1];
    assert.equal(list?.type, "bulletList");
    if (list?.type === "bulletList") assert.deepEqual(list.attrs.index, config);
  }

  const invalid = validateDocV2State({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content: [indexBlock(id(20), [2, 1], "tab")] },
  });
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.equal(invalid.error.reason, "invalid_attribute");
});

test("an inserted index materialises nested bullet lists of stable internal references", () => {
  let next = 100;
  const mint = (): string => id(next++);
  const state = sampleState();
  const entries = docV2IndexEntries(state, { levels: [2, 3], scope: "tab" }, { tabId: "main" });
  const block = createDocV2IndexBlock({
    nodeId: id(200),
    config: { levels: [2, 3], scope: "tab" },
    entries,
    mintNodeId: mint,
  });
  assert.equal(block.type, "bulletList");
  assert.deepEqual(block.attrs.index, { levels: [2, 3], scope: "tab" });
  assert.equal(block.content.length, 2, "two level-2 sections at the root");
  const first = block.content[0]!;
  const refJson = JSON.stringify(first);
  assert.ok(refJson.includes(id(3)), "first item references the first heading id");
  assert.ok(refJson.includes(id(5)), "nested subsection is inside the first item");
  assert.ok(refJson.includes("First section"));
  const withIndex = okState([...state.doc.content, block]);
  assert.equal(docV2Outline(withIndex).length, 4, "index entries are not headings");
});

test("internal references resolve across allowed tabs and hide private tabs without leaking them", () => {
  const main = okState([
    paragraph(id(1), "", [{ type: "link", attrs: { href: "#x", title: null } }]),
    {
      type: "paragraph",
      attrs: { nodeId: id(2) },
      content: [
        { type: "text", text: "See " },
        { type: "internalRef", attrs: { nodeId: id(40), targetNodeId: id(30), label: "Other" } },
        { type: "internalRef", attrs: { nodeId: id(41), targetNodeId: id(99), label: "Missing" } },
      ],
    },
  ]);
  const privateTab = okState([heading(id(30), 2, "Secret plan")]);
  const tabs = [
    { tabId: "main", state: main },
    { tabId: "private", state: privateTab },
  ];
  const all = docV2InternalRefStates(tabs);
  const resolved = all.find((entry) => entry.nodeId === id(40));
  assert.deepEqual(
    [resolved?.state, resolved?.targetTabId, resolved?.targetTitle],
    ["resolved", "private", "Secret plan"],
  );
  assert.equal(all.find((entry) => entry.nodeId === id(41))?.state, "missing");
  const allowedOnly = docV2InternalRefStates(tabs, { allowedTabIds: ["main"] });
  const hidden = allowedOnly.find((entry) => entry.nodeId === id(40));
  assert.equal(hidden?.state, "out-of-scope");
  assert.equal(hidden?.targetTabId, undefined);
  assert.equal(hidden?.targetTitle, undefined);
  assert.ok(!JSON.stringify(hidden).includes("Secret plan"));
});

test("search finds matches across blocks, respects locks and replaces in one validated result", () => {
  const state = okState([
    heading(id(1), 1, "Plan and plan"),
    paragraph(id(2), "Plan body with PLAN."),
    paragraph(id(3), "Locked plan body"),
    paragraph(id(4), "Untouched"),
  ]);
  const found = searchDocV2(state, "plan", { caseSensitive: false });
  assert.equal(found.length, 5);
  assert.deepEqual(
    found.slice(0, 4).map((match) => [match.blockNodeId, match.start, match.end]),
    [
      [id(1), 0, 4],
      [id(1), 9, 13],
      [id(2), 0, 4],
      [id(2), 15, 19],
    ],
  );
  const withLocked = searchDocV2(state, "plan", {
    caseSensitive: false,
    includeLocked: true,
    lockedNodeIds: [id(3)],
  });
  assert.equal(withLocked.length, 5);
  assert.equal(withLocked.find((match) => match.blockNodeId === id(3))?.locked, true);
  const withoutLocked = searchDocV2(state, "plan", { caseSensitive: false, lockedNodeIds: [id(3)] });
  assert.equal(withoutLocked.length, 4);

  const replaced = replaceAllDocV2(state, {
    query: "plan",
    replacement: "Roadmap",
    caseSensitive: false,
    lockedNodeIds: [id(3)],
  });
  assert.equal(replaced.ok, true);
  if (!replaced.ok) return;
  assert.equal(replaced.value.replacements, 4);
  assert.equal(replaced.value.skippedLocked, 1);
  assert.deepEqual([...replaced.value.affectedNodeIds].sort(), [id(1), id(2)].sort());
  const text = (nodeId: string): string =>
    JSON.stringify(replaced.value.state.doc.content.find((node) => node.attrs.nodeId === nodeId));
  assert.ok(text(id(1)).includes("Roadmap and Roadmap"));
  assert.ok(text(id(2)).includes("Roadmap body with Roadmap."));
  assert.ok(text(id(3)).includes("Locked plan body"), "locked block unchanged");
  assert.equal(replaced.value.state.doc.content.length, state.doc.content.length);
});

test("replace across tabs is atomic, skips locks per tab and refuses invalid replacements without partial writes", () => {
  const a = okState([paragraph(id(1), "shared word"), paragraph(id(2), "locked word")]);
  const b = okState([paragraph(id(3), "another shared")]);
  const okResult = replaceAllDocV2Tabs(
    [
      { tabId: "main", state: a, lockedNodeIds: [id(2)] },
      { tabId: "notes", state: b },
    ],
    { query: "word", replacement: "term" },
  );
  assert.equal(okResult.ok, true);
  if (!okResult.ok) return;
  assert.equal(okResult.value.replacements, 1);
  assert.equal(okResult.value.skippedLocked, 1);
  assert.deepEqual(
    [...okResult.value.affectedTabIds],
    ["main", "notes"].filter((tab) => tab === "main"),
  );
  assert.ok(JSON.stringify(okResult.value.tabs[0]!.state).includes("shared term"));
  assert.ok(JSON.stringify(okResult.value.tabs[0]!.state).includes("locked word"));
  assert.equal(okResult.value.tabs[1]!.changed, false);

  const bad = replaceAllDocV2Tabs(
    [
      { tabId: "main", state: a },
      { tabId: "notes", state: b },
    ],
    { query: "shared", replacement: "bad\u0000replacement" },
  );
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.equal(bad.reason, "invalid_character");
});

test("replacement preserves inline links and marks around the replaced text", () => {
  const state = okState([
    {
      type: "paragraph",
      attrs: { nodeId: id(1) },
      content: [
        { type: "text", text: "open " },
        { type: "text", text: "old", marks: [{ type: "bold" }] },
        {
          type: "text",
          text: " close",
          marks: [{ type: "link", attrs: { href: "https://example.com", title: null } }],
        },
      ],
    },
  ]);
  const replaced = replaceAllDocV2(state, { query: "old", replacement: "new" });
  assert.equal(replaced.ok, true);
  if (!replaced.ok) return;
  const first = replaced.value.state.doc.content[0]!;
  assert.equal(first.type, "paragraph");
  if (first.type !== "paragraph") return;
  assert.equal(first.content.map((child) => (child.type === "text" ? child.text : "")).join(""), "open new close");
  const boldText = first.content.find(
    (child) => child.type === "text" && child.marks?.some((mark) => mark.type === "bold"),
  );
  assert.ok(boldText !== undefined);
  const linkText = first.content.find(
    (child) => child.type === "text" && child.marks?.some((mark) => mark.type === "link"),
  );
  assert.ok(linkText !== undefined);
});

test("duplicating a document keeps content and gives every node a fresh id", () => {
  const state = sampleState();
  let next = 1000;
  const result = cloneDocV2WithFreshIds(state, () => id(next++));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const oldIds = new Set(JSON.stringify(state).match(/n_[0-9a-f]{32}/g) ?? []);
  const newIds = new Set(JSON.stringify(result.value).match(/n_[0-9a-f]{32}/g) ?? []);
  assert.equal(oldIds.size, newIds.size);
  for (const nodeId of newIds) assert.ok(!oldIds.has(nodeId));
  assert.deepEqual(
    docV2Outline(result.value).map((entry) => [entry.level, entry.title]),
    docV2Outline(state).map((entry) => [entry.level, entry.title]),
  );
});

test("rendered document index follows headings dynamically and hides tabs outside the allowed set", () => {
  const main = okState([
    heading(id(1), 1, "Main title"),
    indexBlock(id(2), [1, 2], "document"),
    heading(id(3), 2, "Main section"),
  ]);
  const privateTab = okState([heading(id(4), 1, "Private plan")]);
  const render = renderDocV2Reading(main, {
    tabId: "main",
    tabs: [
      { tabId: "main", state: main },
      { tabId: "private", state: privateTab },
    ],
    allowedTabIds: ["main"],
  });
  assert.equal(render.ok, true);
  if (!render.ok) return;
  assert.ok(render.value.html.includes("Main title"));
  assert.ok(render.value.html.includes("Main section"));
  assert.ok(!render.value.html.includes("Private plan"));
  assert.ok(!render.value.html.includes(id(4)));
  const block = render.value.model.blocks.find((entry) => entry.kind === "index");
  assert.ok(block !== undefined && block.kind === "index");
  if (block?.kind === "index") {
    assert.deepEqual(
      block.entries.map((entry) => [entry.nodeId, entry.level, entry.label]),
      [
        [id(1), 1, "Main title"],
        [id(3), 2, "Main section"],
      ],
    );
  }
  const all = renderDocV2Reading(main, {
    tabId: "main",
    tabs: [
      { tabId: "main", state: main },
      { tabId: "private", state: privateTab },
    ],
    allowedTabIds: ["main", "private"],
    resolveInternalRef: (ref) => {
      if (ref.targetNodeId === id(4)) return { kind: "link", href: "/share/t?tab=private#n4" };
      return ref.targetNodeId === id(1) || ref.targetNodeId === id(3)
        ? { kind: "link", href: `#${ref.targetNodeId}` }
        : { kind: "out-of-scope" };
    },
  });
  assert.equal(all.ok, true);
  if (!all.ok) return;
  assert.ok(all.value.html.includes("Private plan"));
  assert.ok(all.value.html.includes('href="/share/t?tab=private#n4"'));
});

test("duplicating a tab remaps internal references to the copied heading ids", () => {
  let next = 500;
  const mint = (): string => id(next++);
  const state = okState([
    heading(id(1), 1, "Title"),
    {
      type: "paragraph",
      attrs: { nodeId: id(2) },
      content: [{ type: "internalRef", attrs: { nodeId: id(3), targetNodeId: id(1), label: "Title" } }],
    },
  ]);
  const cloned = cloneDocV2WithFreshIds(state, mint);
  assert.equal(cloned.ok, true);
  if (!cloned.ok) return;
  const newHeading = cloned.value.doc.content[0]!;
  const ref = JSON.stringify(cloned.value.doc.content[1]);
  assert.ok(ref.includes(newHeading.attrs.nodeId));
  assert.ok(!ref.includes(`"targetNodeId":"${id(1)}"`), "internal reference no longer targets the source tab");
});

test("materialised index blocks refresh from headings while keeping node ids stable", () => {
  let next = 800;
  const mint = (): string => id(next++);
  const entries = docV2IndexEntries(okState([heading(id(1), 1, "Before"), heading(id(2), 2, "Section")]), {
    levels: [1, 2],
    scope: "tab",
  });
  const block = createDocV2IndexBlock({
    nodeId: id(700),
    config: { levels: [1, 2], scope: "tab" },
    entries,
    mintNodeId: mint,
  });
  const oldState = okState([heading(id(1), 1, "Before"), block, heading(id(2), 2, "Section")]);
  const rebuilt = okState([heading(id(1), 1, "After"), block, heading(id(2), 2, "Section")]);
  const unchanged = refreshDocV2IndexBlocks(oldState, { tabId: "main" });
  assert.equal("changed" in unchanged && unchanged.changed, false);
  const refreshed = refreshDocV2IndexBlocks(rebuilt, { tabId: "main" });
  assert.equal("value" in refreshed && refreshed.changed, true);
  if (!("value" in refreshed)) return;
  const refreshedBlock = refreshed.value.doc.content[1];
  assert.equal(refreshedBlock?.attrs.nodeId, id(700));
  assert.ok(JSON.stringify(refreshedBlock).includes("After"));
  assert.ok(!JSON.stringify(refreshedBlock).includes("Before"));
  const again = refreshDocV2IndexBlocks(refreshed.value, { tabId: "main" });
  assert.equal("changed" in again && again.changed, false);
});

test("an index whose first heading is deeper than a later heading still renders every entry", () => {
  const main = okState([heading(id(1), 3, "Deep"), heading(id(2), 2, "Shallower"), indexBlock(id(3), [2, 3], "tab")]);
  const render = renderDocV2Reading(main, { tabId: "main" });
  assert.equal(render.ok, true);
  if (!render.ok) return;
  assert.ok(render.value.html.includes("Deep"));
  assert.ok(render.value.html.includes("Shallower"));
  const links = render.value.html.match(/class="doc-index-link"/g) ?? [];
  assert.equal(links.length, 2);
});
