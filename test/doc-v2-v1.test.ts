import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DOC_V2_FORMAT_VERSION,
  DOC_V2_NODE_ID_PATTERN,
  canonicalDocV2,
  validateDocV2State,
  type DocV2State,
} from "@artiflow/domain/doc-v2";
import {
  DOC_V2_V1_MAP_FORMAT_VERSION,
  canonicalDocV2V1Map,
  convertV1TabToDocV2,
  docV2NodeIdOfLegacyBlock,
  legacyBlockIdOf,
  validateDocV2V1Map,
  type DocV2V1Block,
  type DocV2V1Map,
  type DocV2V1TabMap,
} from "@artiflow/domain/doc-v2-v1";
import { documentBlocks } from "@artiflow/domain/document-operations";

const V1_TEXT = [
  "# Guía de café 🎯",
  "",
  "Párrafo con **negrita**, *cursiva*, `código` y [enlace](https://example.com).",
  "",
  "- Elemento con ñ",
  "",
  "| Ítem | Precio |",
  "| --- | ---: |",
  "| Café | 3.50 |",
  "| Té | 2.25 |",
  "",
  "```ts",
  "const total = 7;",
  "```",
].join("\n");

const deepFreeze = <T>(value: T): T => {
  if (value === null || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const mintFrom = (start = 0): (() => string) => {
  let current = start;
  return () => {
    current += 1;
    return nodeIdOf(current);
  };
};

const legacyBlocks = (text: string): DocV2V1Block[] =>
  documentBlocks(text).map((block, index) => ({
    id: `b_${(index + 1).toString(16).padStart(8, "0")}`,
    kind: block.kind,
    content: block.content,
  }));

const collectNodeIds = (state: DocV2State): string[] => {
  const found: string[] = [];
  const visit = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    const candidate = node as { attrs?: { nodeId?: unknown }; content?: unknown };
    if (typeof candidate.attrs?.nodeId === "string") found.push(candidate.attrs.nodeId);
    if (Array.isArray(candidate.content)) for (const child of candidate.content) visit(child);
  };
  visit(state.doc);
  return found;
};

const failed = (result: { ok: true; value: unknown } | { ok: false; error: unknown }): Record<string, unknown> => {
  assert.equal(result.ok, false, "the operation is rejected");
  if (result.ok) throw new Error("unreachable");
  return result.error as Record<string, unknown>;
};

const mapWith = (tabs: Record<string, DocV2V1TabMap>): DocV2V1Map => ({
  formatVersion: DOC_V2_V1_MAP_FORMAT_VERSION,
  kind: "doc-v1-map",
  schemaVersion: 1,
  tabs,
});

test("converts two v1 tabs sharing legacy block ids into distinct reversible node ids", () => {
  const blocks = legacyBlocks(V1_TEXT);
  assert.ok(blocks.length >= 5);
  const firstInput = deepFreeze({
    tabId: "main",
    document: { formatVersion: 1, text: V1_TEXT },
    blocks,
  });
  const firstSnapshot = clone(firstInput);
  const first = convertV1TabToDocV2(firstInput, { mintNodeId: mintFrom() });
  assert.equal(first.ok, true, first.ok ? "" : JSON.stringify(first.error));
  if (!first.ok) throw new Error("unreachable");
  assert.deepEqual(firstInput, firstSnapshot, "conversion does not mutate the v1 input");
  assert.equal(first.value.state.formatVersion, DOC_V2_FORMAT_VERSION);
  assert.equal(validateDocV2State(first.value.state).ok, true);
  assert.equal(validateDocV2V1Map(first.value.map).ok, true);

  for (const block of blocks) {
    const mapped: string | undefined = first.value.mappedBlocks[block.id];
    assert.match(mapped ?? "", DOC_V2_NODE_ID_PATTERN);
    assert.equal(docV2NodeIdOfLegacyBlock(first.value.map, "main", block.id), mapped);
    assert.equal(legacyBlockIdOf(first.value.map, "main", mapped as string), block.id);
  }

  const frozenMap = deepFreeze(clone(first.value.map));
  const mapSnapshot = clone(frozenMap);
  const secondInput = deepFreeze({
    tabId: "second",
    document: { formatVersion: 1, text: V1_TEXT },
    blocks,
  });
  const second = convertV1TabToDocV2(secondInput, { map: frozenMap, mintNodeId: mintFrom() });
  assert.equal(second.ok, true, second.ok ? "" : JSON.stringify(second.error));
  if (!second.ok) throw new Error("unreachable");
  assert.deepEqual(frozenMap, mapSnapshot, "conversion does not mutate the shared map");
  assert.equal(validateDocV2State(second.value.state).ok, true);
  assert.equal(validateDocV2V1Map(second.value.map).ok, true);
  assert.deepEqual(Object.keys(second.value.map.tabs).sort(), ["main", "second"]);

  const mainIds = new Set<string>();
  const secondIds = new Set<string>();
  for (const block of blocks) {
    const mainNodeId = docV2NodeIdOfLegacyBlock(second.value.map, "main", block.id);
    const secondNodeId = docV2NodeIdOfLegacyBlock(second.value.map, "second", block.id);
    assert.match(mainNodeId ?? "", DOC_V2_NODE_ID_PATTERN);
    assert.match(secondNodeId ?? "", DOC_V2_NODE_ID_PATTERN);
    assert.notEqual(mainNodeId, secondNodeId, "the same legacy block id maps to distinct node ids per tab");
    assert.equal(legacyBlockIdOf(second.value.map, "main", mainNodeId as string), block.id);
    assert.equal(legacyBlockIdOf(second.value.map, "second", secondNodeId as string), block.id);
    assert.equal(
      legacyBlockIdOf(
        second.value.map,
        "second",
        docV2NodeIdOfLegacyBlock(second.value.map, "main", block.id) as string,
      ),
      null,
    );
    assert.equal(docV2NodeIdOfLegacyBlock(second.value.map, "main", "b_fffffffe"), null);
    assert.ok(mainNodeId !== null);
    mainIds.add(mainNodeId as string);
    secondIds.add(secondNodeId as string);
  }

  const firstStateIds = collectNodeIds(first.value.state);
  const secondStateIds = collectNodeIds(second.value.state);
  assert.ok(new Set(firstStateIds).size > mainIds.size, "children receive their own node ids");
  assert.ok(new Set(secondStateIds).size > secondIds.size, "children receive their own node ids");
  for (const nodeId of firstStateIds) assert.equal(secondIds.has(nodeId), false);
  for (const nodeId of secondStateIds) assert.equal(mainIds.has(nodeId), false);
  const allIds = [...firstStateIds, ...secondStateIds];
  assert.equal(new Set(allIds).size, allIds.length, "node ids are unique across both tabs");

  for (const tab of Object.values(second.value.map.tabs)) {
    const tabIds = new Set(tab.nodeIds);
    assert.equal(tabIds.size, tab.nodeIds.length);
    for (const nodeId of tab.nodeIds) assert.match(nodeId, DOC_V2_NODE_ID_PATTERN);
    for (const nodeId of Object.values(tab.bToN)) assert.equal(tabIds.has(nodeId), true);
  }

  const canonicalMap = canonicalDocV2V1Map(second.value.map);
  const reparsedMap = validateDocV2V1Map(JSON.parse(canonicalMap));
  assert.equal(reparsedMap.ok, true);
  if (!reparsedMap.ok) throw new Error("unreachable");
  assert.equal(canonicalDocV2V1Map(reparsedMap.value), canonicalMap);
  assert.equal(canonicalDocV2(first.value.state).length > 0, true);
});

test("renders v1 tables, marks, code and Unicode into the scoped v2 model", () => {
  const blocks = legacyBlocks(V1_TEXT);
  const converted = convertV1TabToDocV2(
    { tabId: "main", document: { formatVersion: 1, text: V1_TEXT }, blocks },
    { mintNodeId: mintFrom() },
  );
  assert.equal(converted.ok, true);
  if (!converted.ok) throw new Error("unreachable");
  const content = converted.value.state.doc.content;

  const heading = content.find((node) => node.type === "heading");
  assert.ok(heading !== undefined && heading.type === "heading");
  assert.equal(heading.attrs.level, 1);
  const headingText = heading.content.find((node) => node.type === "text");
  assert.ok(headingText !== undefined && headingText.type === "text");
  assert.equal(headingText.text, "Guía de café 🎯");

  const paragraph = content.find((node) => node.type === "paragraph");
  assert.ok(paragraph !== undefined && paragraph.type === "paragraph");
  const texts = paragraph.content.filter((node) => node.type === "text");
  assert.equal(texts.map((node) => node.text).join(""), "Párrafo con negrita, cursiva, código y enlace.");
  const bold = texts.find((node) => node.marks?.some((mark) => mark.type === "bold"));
  assert.equal(bold?.text, "negrita");
  const italic = texts.find((node) => node.marks?.some((mark) => mark.type === "italic"));
  assert.equal(italic?.text, "cursiva");
  const code = texts.find((node) => node.marks?.some((mark) => mark.type === "code"));
  assert.equal(code?.text, "código");
  const link = texts.find((node) => node.marks?.some((mark) => mark.type === "link"));
  assert.equal(link?.text, "enlace");
  assert.deepEqual(
    link?.marks?.find((mark) => mark.type === "link"),
    { type: "link", attrs: { href: "https://example.com", title: null } },
  );

  const table = content.find((node) => node.type === "table");
  assert.ok(table !== undefined && table.type === "table");
  assert.deepEqual(
    table.attrs.columns.map((column) => ({
      key: column.key,
      label: column.label,
      type: column.type,
      formula: column.formula,
    })),
    [
      { key: "c1", label: "Ítem", type: "text", formula: null },
      { key: "c2", label: "Precio", type: "text", formula: null },
    ],
  );
  assert.equal(table.content.length, 3);
  assert.equal(
    table.content[0]?.content.every((cell) => cell.type === "tableHeader"),
    true,
  );
  assert.equal(
    table.content[1]?.content.every((cell) => cell.type === "tableCell"),
    true,
  );

  const codeBlock = content.find((node) => node.type === "codeBlock");
  assert.ok(codeBlock !== undefined && codeBlock.type === "codeBlock");
  assert.equal(codeBlock.attrs.language, "ts");
  assert.equal(codeBlock.content[0]?.text, "const total = 7;");
});

test("refuses unknown versions, malformed v1 blocks and bad tables with located errors", () => {
  const blocks = legacyBlocks(V1_TEXT);
  const baseInput = { tabId: "main", document: { formatVersion: 1, text: V1_TEXT }, blocks };

  for (const version of [0, 2, 3, "1"]) {
    const result = convertV1TabToDocV2({
      ...baseInput,
      document: { formatVersion: version as number, text: V1_TEXT },
    });
    const error = failed(result);
    assert.equal(error.code, "unsupported_document_version");
    assert.equal(error.reason, "unsupported_document_version");
    assert.equal(error.pointer, "/document/formatVersion");
    assert.equal(error.tabId, "main");
  }

  const badTab = failed(convertV1TabToDocV2({ ...baseInput, tabId: "bad tab!" }));
  assert.equal(badTab.reason, "invalid_tab_id");
  assert.equal(badTab.pointer, "/tabId");

  const badBlockMap = clone(blocks);
  const badBlockTarget = badBlockMap[0];
  assert.ok(badBlockTarget !== undefined);
  badBlockMap[0] = { ...badBlockTarget, id: "heading-1" };
  deepFreeze(badBlockMap);
  const badBlock = failed(convertV1TabToDocV2({ ...baseInput, blocks: badBlockMap }));
  assert.equal(badBlock.reason, "invalid_block_id");
  assert.equal(badBlock.pointer, "/blocks/0/id");

  const firstBlock = blocks[0];
  const secondBlock = blocks[1];
  assert.ok(firstBlock !== undefined && secondBlock !== undefined);
  const duplicate = [firstBlock, { ...secondBlock, id: firstBlock.id }, ...blocks.slice(2)];
  const duplicateError = failed(convertV1TabToDocV2({ ...baseInput, blocks: duplicate }));
  assert.equal(duplicateError.reason, "duplicate_block_id");
  assert.equal(duplicateError.pointer, "/blocks/1/id");

  const changedContent = blocks.map((block, index) =>
    index === 1 ? { ...block, content: `${block.content} cambiado` } : block,
  );
  const contentError = failed(convertV1TabToDocV2({ ...baseInput, blocks: changedContent }));
  assert.equal(contentError.reason, "block_mismatch");
  assert.equal(contentError.pointer, "/blocks/1/content");

  const changedKind = blocks.map((block, index) => (index === 1 ? { ...block, kind: "heading" as const } : block));
  const kindError = failed(convertV1TabToDocV2({ ...baseInput, blocks: changedKind }));
  assert.equal(kindError.reason, "block_mismatch");
  assert.equal(kindError.pointer, "/blocks/1/kind");

  const missing = failed(convertV1TabToDocV2({ ...baseInput, blocks: blocks.slice(0, -1) }));
  assert.equal(missing.reason, "block_mismatch");
  assert.equal(missing.pointer, "/blocks");

  const badTableText = "| A | B |\n| --- | --- |\n| solo |";
  const badTableBlocks = legacyBlocks(badTableText);
  const badTable = failed(
    convertV1TabToDocV2({
      tabId: "main",
      document: { formatVersion: 1, text: badTableText },
      blocks: badTableBlocks,
    }),
  );
  assert.equal(badTable.reason, "invalid_v1_table");
  assert.equal(badTable.pointer, "/blocks/0/content");

  const frozenBad = deepFreeze({ ...baseInput, blocks: duplicate });
  const snapshot = clone(frozenBad);
  failed(convertV1TabToDocV2(frozenBad));
  assert.deepEqual(frozenBad, snapshot, "rejected conversion leaves the input intact");
});

test("validates map bijections, cross-tab uniqueness and missing node registry entries", () => {
  const blocks = legacyBlocks(V1_TEXT);
  const first = convertV1TabToDocV2(
    { tabId: "main", document: { formatVersion: 1, text: V1_TEXT }, blocks },
    { mintNodeId: mintFrom() },
  );
  assert.equal(first.ok, true);
  if (!first.ok) throw new Error("unreachable");
  const second = convertV1TabToDocV2(
    { tabId: "second", document: { formatVersion: 1, text: V1_TEXT }, blocks },
    { map: first.value.map, mintNodeId: mintFrom() },
  );
  assert.equal(second.ok, true);
  if (!second.ok) throw new Error("unreachable");
  const validMap = second.value.map;

  const mainTab = clone(validMap.tabs.main) as DocV2V1TabMap;
  const secondTab = clone(validMap.tabs.second) as DocV2V1TabMap;
  const firstBlock = blocks[0];
  assert.ok(firstBlock !== undefined);

  const swapped = clone(validMap);
  const swappedTab = swapped.tabs.main as DocV2V1TabMap;
  const mainNodeId = swappedTab.bToN[firstBlock.id] as string;
  swappedTab.bToN[firstBlock.id] = swappedTab.nodeIds.find((nodeId) => nodeId !== mainNodeId) as string;
  const swappedError = failed(validateDocV2V1Map(swapped));
  assert.equal(swappedError.reason, "invalid_map_bijection");
  assert.equal(swappedError.tabId, "main");

  const duplicateAcross = mapWith({
    main: clone(mainTab),
    second: { ...clone(secondTab), nodeIds: [...secondTab.nodeIds, mainNodeId] },
  });
  const duplicateAcrossError = failed(validateDocV2V1Map(duplicateAcross));
  assert.equal(duplicateAcrossError.reason, "invalid_map_bijection");
  assert.equal(duplicateAcrossError.tabId, "second");
  assert.equal((duplicateAcrossError.detail as Record<string, unknown>).duplicateAcrossTabs, "main");

  const duplicateWithin = mapWith({
    main: { ...clone(mainTab), nodeIds: [...mainTab.nodeIds, mainNodeId] },
  });
  const duplicateWithinError = failed(validateDocV2V1Map(duplicateWithin));
  assert.equal(duplicateWithinError.reason, "invalid_map_bijection");

  const missingRegistry = mapWith({
    main: { ...clone(mainTab), nodeIds: mainTab.nodeIds.filter((nodeId) => nodeId !== mainNodeId) },
  });
  const missingError = failed(validateDocV2V1Map(missingRegistry));
  assert.equal(missingError.reason, "invalid_map_bijection");
  assert.equal((missingError.detail as Record<string, unknown>).missingFromNodeIds, mainNodeId);

  const badNodeId = mapWith({
    main: { ...clone(mainTab), nodeIds: [...mainTab.nodeIds, "b_00000000"] },
  });
  const badNodeIdError = failed(validateDocV2V1Map(badNodeId));
  assert.equal(badNodeIdError.reason, "invalid_node_id");
  assert.match(String(badNodeIdError.pointer), /^\/tabs\/main\/nodeIds\/\d+$/);

  const extraKey = clone(validMap) as unknown as Record<string, unknown>;
  const extraTabs = extraKey.tabs as Record<string, Record<string, unknown>>;
  (extraTabs.main as Record<string, unknown>).surplus = true;
  const extraError = failed(validateDocV2V1Map(extraKey));
  assert.equal(extraError.reason, "invalid_map");
  assert.equal(extraError.pointer, "/tabs/main/surplus");

  const wrongVersion = failed(validateDocV2V1Map({ ...clone(validMap), formatVersion: 3 }));
  assert.equal(wrongVersion.reason, "invalid_map");
  assert.equal(wrongVersion.pointer, "/formatVersion");

  const sameBlockAcrossTabs = mapWith({
    main: clone(mainTab),
    second: clone(secondTab),
  });
  assert.equal(
    validateDocV2V1Map(sameBlockAcrossTabs).ok,
    true,
    "the same b_ is valid in two tabs with distinct n_ ids",
  );

  const frozen = deepFreeze(clone(validMap));
  assert.equal(validateDocV2V1Map(frozen).ok, true);
});

test("retries collision-prone mints, rejects exhausted or malformed ids and never mutates inputs", () => {
  const blocks = legacyBlocks(V1_TEXT);
  const frozenBlocks = deepFreeze(clone(blocks));
  const first = convertV1TabToDocV2(
    { tabId: "main", document: { formatVersion: 1, text: V1_TEXT }, blocks: frozenBlocks },
    { mintNodeId: mintFrom() },
  );
  assert.equal(first.ok, true);
  if (!first.ok) throw new Error("unreachable");
  const firstBlock = blocks[0];
  assert.ok(firstBlock !== undefined);
  const mainRoot = first.value.map.tabs.main?.bToN[firstBlock.id] as string;

  let call = 0;
  const collidingThenFresh = (): string => {
    call += 1;
    return call === 1 ? mainRoot : nodeIdOf(10_000 + call);
  };
  const retried = convertV1TabToDocV2(
    { tabId: "second", document: { formatVersion: 1, text: V1_TEXT }, blocks: frozenBlocks },
    { map: deepFreeze(clone(first.value.map)), mintNodeId: collidingThenFresh },
  );
  assert.equal(retried.ok, true, retried.ok ? "" : JSON.stringify(retried.error));
  if (!retried.ok) throw new Error("unreachable");
  const secondRoot = retried.value.map.tabs.second?.bToN[firstBlock.id];
  assert.notEqual(secondRoot, mainRoot);
  assert.match(secondRoot ?? "", DOC_V2_NODE_ID_PATTERN);
  assert.ok(call >= 2);

  let exhaustedCalls = 0;
  const exhausted = failed(
    convertV1TabToDocV2(
      { tabId: "second", document: { formatVersion: 1, text: V1_TEXT }, blocks: frozenBlocks },
      {
        map: deepFreeze(clone(first.value.map)),
        mintNodeId: () => {
          exhaustedCalls += 1;
          return mainRoot;
        },
      },
    ),
  );
  assert.equal(exhausted.reason, "node_id_collision");
  assert.equal(exhausted.tabId, "second");
  assert.ok(exhaustedCalls > 1);

  const malformed = failed(
    convertV1TabToDocV2(
      { tabId: "second", document: { formatVersion: 1, text: V1_TEXT }, blocks: frozenBlocks },
      { map: deepFreeze(clone(first.value.map)), mintNodeId: () => "b_00000000" },
    ),
  );
  assert.equal(malformed.reason, "invalid_node_id");
  assert.equal(malformed.pointer, "/blocks/0/id");

  const throwing = failed(
    convertV1TabToDocV2(
      { tabId: "second", document: { formatVersion: 1, text: V1_TEXT }, blocks: frozenBlocks },
      {
        map: deepFreeze(clone(first.value.map)),
        mintNodeId: () => {
          throw new Error("no entropy");
        },
      },
    ),
  );
  assert.equal(throwing.reason, "node_id_collision");

  const frozenInput = deepFreeze({
    tabId: "main",
    document: { formatVersion: 1, text: V1_TEXT },
    blocks: frozenBlocks,
  });
  const snapshot = clone(frozenInput);
  failed(
    convertV1TabToDocV2(frozenInput, {
      mintNodeId: () => "n_bad",
    }),
  );
  assert.deepEqual(frozenInput, snapshot);
});
