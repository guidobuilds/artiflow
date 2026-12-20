import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import {
  DOC_V2_FORMAT_VERSION,
  canonicalizeDocV2,
  validateDocV2State,
  type DocV2ImageNode,
  type DocV2State,
} from "@artiflow/domain/doc-v2";
import {
  canonicalDocV2ConversionMap,
  convertGfmMarkdownToDocV2,
  docV2NodeIdOfLegacyBlockInMap,
  legacyBlockIdOfDocV2NodeInMap,
  projectMarkdown,
  sourceBytesOfConversionTab,
  sourceTextOfConversionTab,
  validateDocV2ConversionMap,
  type ConvertGfmMarkdownValue,
  type DocV2ConversionMap,
  type DocV2ResolvedImage,
} from "@artiflow/domain/doc-v2-markdown";
import { applyDocV2Operations } from "@artiflow/domain/doc-v2-operations";
import { documentBlocks } from "@artiflow/domain/document-operations";
import { markdown } from "@artiflow/domain/markdown-doc";
import { docsV2Fixture, docsV2FixtureBytes, docsV2Scenarios } from "./helpers/docs-v2-fixtures.ts";

const ARTIFACT_ID = "7a3f5b90-1c2d-4e3f-8a9b-0d1e2f3a4b5c";

const deepFreeze = <T>(value: T): T => {
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Uint8Array) return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
};

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const deterministicMint = (start = 0): (() => string) => {
  let counter = start;
  return () => {
    counter += 1;
    return `n_${counter.toString(16).padStart(32, "0")}`;
  };
};

const legacyBlocksFor = (text: string, shared?: { content: string; id: string }) =>
  documentBlocks(text).map((block, index) => ({
    id:
      shared !== undefined && block.content === shared.content
        ? shared.id
        : `b_${(index + 1).toString(16).padStart(8, "0")}`,
    kind: block.kind,
    content: block.content,
  }));

const imageResolver = (): Record<string, DocV2ResolvedImage> => ({
  "image.png": { sha256: sha256(docsV2FixtureBytes("image.png")) },
});

const convertFixture = (name: Parameters<typeof docsV2Fixture>[0]): ConvertGfmMarkdownValue => {
  const text = docsV2Fixture(name);
  const bytes = docsV2FixtureBytes(name);
  const result = convertGfmMarkdownToDocV2(
    {
      artifactId: ARTIFACT_ID,
      tabId: "main",
      document: { formatVersion: 1, text },
      blocks: legacyBlocksFor(text),
      sourceBytes: bytes,
      sourceSeq: 3,
      boundarySeq: 4,
    },
    { mintNodeId: deterministicMint(), assets: imageResolver() },
  );
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.error));
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const convertText = (
  text: string,
  options: Parameters<typeof convertGfmMarkdownToDocV2>[1] = {},
  blocks = legacyBlocksFor(text),
) => {
  const result = convertGfmMarkdownToDocV2(
    {
      artifactId: ARTIFACT_ID,
      tabId: "main",
      document: { formatVersion: 1, text },
      blocks,
    },
    { mintNodeId: deterministicMint(), ...options },
  );
  return result;
};

const walkNodes = (node: unknown, visit: (record: Record<string, unknown>) => void): void => {
  if (typeof node !== "object" || node === null) return;
  const record = node as Record<string, unknown>;
  visit(record);
  if (Array.isArray(record.content)) {
    for (const child of record.content) walkNodes(child, visit);
  }
};

const textContentOf = (state: DocV2State): string => {
  const parts: string[] = [];
  walkNodes(state.doc, (record) => {
    if (record.type === "text" && typeof record.text === "string") parts.push(record.text);
  });
  return parts.join("");
};

test("schema accepts task lists, rules, hard breaks and column alignment while B2 operations still apply", () => {
  const ids = deterministicMint(100);
  const taskListId = ids();
  const taskItemId = ids();
  const taskParagraphId = ids();
  const taskItemTwoId = ids();
  const taskParagraphTwoId = ids();
  const ruleId = ids();
  const paragraphId = ids();
  const tableId = ids();
  const rowId = ids();
  const headerId = ids();
  const headerParagraphId = ids();
  const cellId = ids();
  const cellParagraphId = ids();
  const state: DocV2State = {
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "taskList",
          attrs: { nodeId: taskListId },
          content: [
            {
              type: "taskItem",
              attrs: { nodeId: taskItemId, checked: false },
              content: [
                { type: "paragraph", attrs: { nodeId: taskParagraphId }, content: [{ type: "text", text: "uno" }] },
              ],
            },
            {
              type: "taskItem",
              attrs: { nodeId: taskItemTwoId, checked: true },
              content: [
                { type: "paragraph", attrs: { nodeId: taskParagraphTwoId }, content: [{ type: "text", text: "dos" }] },
              ],
            },
          ],
        },
        { type: "horizontalRule", attrs: { nodeId: ruleId } },
        {
          type: "paragraph",
          attrs: { nodeId: paragraphId },
          content: [{ type: "text", text: "a" }, { type: "hardBreak" }, { type: "text", text: "b" }],
        },
        {
          type: "table",
          attrs: {
            nodeId: tableId,
            columns: [
              { key: "c1", label: "A", type: "text", formula: null, alignment: "center" },
              { key: "c2", label: "B", type: "text", formula: null },
            ],
          },
          content: [
            {
              type: "tableRow",
              attrs: { nodeId: rowId },
              content: [
                {
                  type: "tableHeader",
                  attrs: { nodeId: headerId },
                  content: [
                    { type: "paragraph", attrs: { nodeId: headerParagraphId }, content: [{ type: "text", text: "A" }] },
                  ],
                },
                {
                  type: "tableHeader",
                  attrs: { nodeId: cellId },
                  content: [
                    { type: "paragraph", attrs: { nodeId: cellParagraphId }, content: [{ type: "text", text: "B" }] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  };
  const canonical = canonicalizeDocV2(state);
  assert.equal(canonical.ok, true, canonical.ok ? "" : canonical.error.reason);
  if (canonical.ok) {
    const table = canonical.value.state.doc.content[3];
    assert.ok(table !== undefined && table.type === "table");
    assert.equal(table.attrs.columns[0]?.alignment, "center");
    assert.equal("alignment" in (table.attrs.columns[1] ?? {}), false);
  }
  const projection = projectMarkdown(state);
  assert.equal(projection.markdown.includes("- [ ] uno"), true);
  assert.equal(projection.markdown.includes("- [x] dos"), true);
  assert.equal(projection.markdown.includes("---"), true);
  assert.equal(projection.markdown.includes("\\\n"), true);
  assert.equal(projection.markdown.includes("| :---: | --- |"), true);
  const applied = applyDocV2Operations(state, [
    {
      op: "replace_range",
      target: { nodeId: taskParagraphId },
      start: 0,
      end: 3,
      content: [{ type: "text", text: "primero" }],
    },
  ]);
  assert.equal(applied.ok, true, applied.ok ? "" : applied.error.reason);
  if (applied.ok) {
    const first = applied.value.state.doc.content[0];
    assert.equal(first?.type, "taskList");
    if (first?.type === "taskList") assert.equal(first.content[0]?.attrs.checked, false);
  }
  const invalidTaskItem = validateDocV2State({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [{ type: "taskItem", attrs: { nodeId: ids(), checked: true }, content: [] }],
    },
  });
  assert.equal(invalidTaskItem.ok, false);
  if (!invalidTaskItem.ok) assert.equal(invalidTaskItem.error.reason, "invalid_nesting");
  const invalidAlignment = validateDocV2State({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "table",
          attrs: {
            nodeId: ids(),
            columns: [{ key: "c1", label: "A", type: "text", formula: null, alignment: "justify" }],
          },
          content: [],
        },
      ],
    },
  });
  assert.equal(invalidAlignment.ok, false);
});

test("converts every A2 synthetic GFM fixture from original bytes with preserved content and declared losses", () => {
  for (const name of ["unicode-shareable.md", "links.md", "tables.md", "alignment.md", "navigation.md"] as const) {
    const text = docsV2Fixture(name);
    const bytes = docsV2FixtureBytes(name);
    const frozen = deepFreeze({
      artifactId: ARTIFACT_ID,
      tabId: "main",
      document: { formatVersion: 1, text },
      blocks: legacyBlocksFor(text),
      sourceSeq: 3,
      boundarySeq: 4,
    });
    const result = convertGfmMarkdownToDocV2(frozen, {
      mintNodeId: deterministicMint(),
      assets: imageResolver(),
    });
    assert.equal(result.ok, true, `${name}: ${result.ok ? "" : JSON.stringify(result.error)}`);
    if (!result.ok) continue;
    const value = result.value;
    assert.equal(value.source.sha256, sha256(bytes));
    assert.equal(value.source.byteLength, bytes.length);
    assert.deepEqual(sourceBytesOfConversionTab(value.map, "main"), bytes);
    assert.equal(sourceTextOfConversionTab(value.map, "main"), text);
    assert.deepEqual(value.boundary, { sourceSeq: 3, boundarySeq: 4 });
    assert.equal(value.map.artifactId, ARTIFACT_ID);
    assert.equal(value.map.tabs.main?.origin, "gfm-markdown");
    assert.deepEqual(Object.values(value.mappedBlocks), Object.values(value.map.tabs.main?.legacy.bToN ?? {}));
    assert.equal(validateDocV2ConversionMap(JSON.parse(canonicalDocV2ConversionMap(value.map))).ok, true);
    const projection = projectMarkdown(value.state);
    for (const loss of projection.losses) {
      assert.equal(typeof loss.nodeId, "string");
      assert.equal(loss.nodeId.length > 0, true);
      assert.equal(loss.kind.length > 0, true);
      assert.equal(loss.reason.length > 0, true);
    }
    const reconverted = convertText(projection.markdown);
    assert.equal(
      reconverted.ok,
      true,
      `${name} projection: ${reconverted.ok ? "" : JSON.stringify(reconverted.error)}`,
    );
    if (reconverted.ok) {
      assert.equal(projectMarkdown(reconverted.value.state).markdown, projection.markdown);
    }
  }
  const unicode = convertFixture("unicode-shareable.md");
  const unicodeText = textContentOf(unicode.state);
  for (const sample of ["Árbol", "漢字", "العربية", "🎯", "cafe\u0301", "a\u200bb"]) {
    assert.equal(unicodeText.includes(sample), true, `unicode sample ${sample}`);
  }
  let bold = 0;
  let italic = 0;
  let strike = 0;
  let code = 0;
  let linkCount = 0;
  walkNodes(unicode.state.doc, (record) => {
    if (record.type === "text" && Array.isArray(record.marks)) {
      for (const mark of record.marks as { type?: unknown }[]) {
        if (mark.type === "bold") bold += 1;
        if (mark.type === "italic") italic += 1;
        if (mark.type === "strike") strike += 1;
        if (mark.type === "code") code += 1;
        if (mark.type === "link") linkCount += 1;
      }
    }
  });
  assert.equal(bold > 0 && italic > 0 && strike > 0 && code > 0 && linkCount > 0, true);
  const unicodeTable = unicode.state.doc.content.find((node) => node.type === "table");
  assert.ok(unicodeTable !== undefined && unicodeTable.type === "table");
  assert.deepEqual(
    unicodeTable.attrs.columns.map((column) => column.alignment ?? null),
    ["left", "center", "right"],
  );
  const unicodeImage = unicode.state.doc.content.find((node) => node.type === "image");
  assert.ok(unicodeImage !== undefined && unicodeImage.type === "image");
  assert.equal(unicodeImage.attrs.kind, "asset");
  assert.equal(unicodeImage.attrs.alt, "Portada sintética");
  assert.equal(unicodeImage.attrs.caption, "Portada");
  assert.equal(unicodeImage.attrs.sha256, sha256(docsV2FixtureBytes("image.png")));
  const unicodeProjection = projectMarkdown(unicode.state);
  assert.equal(unicodeProjection.markdown.includes("[detalles](#detalles)"), true);
  assert.equal(unicodeProjection.markdown.includes("[título](#título-ñ)"), true);
  assert.equal(unicodeProjection.markdown.includes('[otro](./otro.md "Otro documento")'), true);
  assert.equal(unicodeProjection.markdown.includes("artiflow-asset://"), true);
  assert.equal(
    unicodeProjection.losses.some((loss) => loss.kind === "image_asset"),
    true,
  );

  const links = convertFixture("links.md");
  assert.equal(
    links.losses.filter((loss) => loss.kind === "link_scheme" && loss.reason === "unsupported_link_scheme").length,
    2,
  );
  const linksProjection = projectMarkdown(links.state);
  for (const href of [
    "https://example.com/docs",
    "#detalles",
    "#título-ñ",
    "./otro.md",
    "mailto:equipo@example.test",
  ]) {
    assert.equal(linksProjection.markdown.includes(href), true, `link href ${href}`);
  }
  assert.equal(
    links.ambiguities.some((item) => item.kind === "heading_anchor_duplicate" && item.detail.slug === "same"),
    true,
  );

  const tables = convertFixture("tables.md");
  const tablesProjection = projectMarkdown(tables.state);
  assert.equal(tablesProjection.markdown.includes("| :--- | :---: | ---: |"), true);
  assert.equal(tablesProjection.markdown.includes("a \\| b"), true);
  assert.equal(tablesProjection.markdown.includes("| Solo encabezado |"), true);
  assert.equal(tablesProjection.markdown.includes("**100**"), true);

  const alignment = convertFixture("alignment.md");
  assert.equal(
    alignment.state.doc.content.some((node) => node.type === "image"),
    true,
  );
  assert.equal(alignment.state.doc.content.filter((node) => node.type === "paragraph").length, 4);
  assert.equal(
    projectMarkdown(alignment.state).losses.some((loss) => loss.kind === "image_asset"),
    true,
  );

  const navigation = convertFixture("navigation.md");
  assert.equal(
    navigation.ambiguities.some((item) => item.kind === "heading_anchor_duplicate" && item.detail.slug === "same"),
    true,
  );
  const navigationProjection = projectMarkdown(navigation.state);
  for (const anchor of ["#detalles", "#título-ñ", "#same", "#ausente", "#navegación-sintética"]) {
    assert.equal(navigationProjection.markdown.includes(anchor), true, `anchor ${anchor}`);
  }
});

test("keeps a reversible artifact map over two A2 tabs that share legacy block ids", () => {
  const scenario = docsV2Scenarios();
  const mint = deterministicMint();
  let map: DocV2ConversionMap | undefined;
  const converted: ConvertGfmMarkdownValue[] = [];
  for (const tab of scenario.tabs.tabs) {
    const shared = { content: tab.blocks[0]?.content ?? "", id: scenario.tabs.sharedBlockId };
    const blocks = legacyBlocksFor(tab.markdown, shared);
    const result = convertGfmMarkdownToDocV2(
      {
        artifactId: scenario.artifactId,
        tabId: tab.tabId,
        document: { formatVersion: 1, text: tab.markdown },
        blocks,
        sourceSeq: 1,
        boundarySeq: scenario.conversionBoundary.boundarySeq,
      },
      { ...(map === undefined ? {} : { map }), mintNodeId: mint },
    );
    assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.error));
    if (!result.ok) throw new Error("unreachable");
    map = result.value.map;
    converted.push(result.value);
  }
  assert.ok(map !== undefined);
  if (map === undefined) return;
  assert.deepEqual(Object.keys(map.tabs), ["main", "notas"]);
  const mainNode = docV2NodeIdOfLegacyBlockInMap(map, "main", scenario.tabs.sharedBlockId);
  const notasNode = docV2NodeIdOfLegacyBlockInMap(map, "notas", scenario.tabs.sharedBlockId);
  assert.ok(mainNode !== null && notasNode !== null);
  assert.notEqual(mainNode, notasNode);
  assert.equal(legacyBlockIdOfDocV2NodeInMap(map, "main", mainNode ?? ""), scenario.tabs.sharedBlockId);
  assert.equal(legacyBlockIdOfDocV2NodeInMap(map, "notas", notasNode ?? ""), scenario.tabs.sharedBlockId);
  assert.equal(docV2NodeIdOfLegacyBlockInMap(map, "missing", scenario.tabs.sharedBlockId), null);
  assert.equal(legacyBlockIdOfDocV2NodeInMap(map, "main", "n_ffffffffffffffffffffffffffffffff"), null);
  const mainIds = new Set(map.tabs.main?.legacy.nodeIds ?? []);
  const notasIds = new Set(map.tabs.notas?.legacy.nodeIds ?? []);
  for (const id of notasIds) assert.equal(mainIds.has(id), false);
  for (const [index, tab] of scenario.tabs.tabs.entries()) {
    const bytes = new TextEncoder().encode(tab.markdown);
    assert.deepEqual(sourceBytesOfConversionTab(map, tab.tabId), bytes);
    assert.equal(sourceTextOfConversionTab(map, tab.tabId), tab.markdown);
    assert.deepEqual(converted[index]?.boundary, {
      sourceSeq: 1,
      boundarySeq: scenario.conversionBoundary.boundarySeq,
    });
  }
  const canonical = canonicalDocV2ConversionMap(map);
  const parsed = JSON.parse(canonical) as DocV2ConversionMap;
  assert.equal(canonicalDocV2ConversionMap(parsed), canonical);
  const validated = validateDocV2ConversionMap(parsed);
  assert.equal(validated.ok, true);
  const projectMain = projectMarkdown(converted[0]?.state as DocV2State);
  assert.equal(projectMain.markdown.includes("Bloque compartido con el mismo identificador."), true);
  assert.equal(projectMarkdown(converted[1]?.state as DocV2State).markdown.includes("# Notas"), true);
  const reused = convertGfmMarkdownToDocV2(
    {
      artifactId: scenario.artifactId,
      tabId: "main",
      document: { formatVersion: 1, text: scenario.tabs.tabs[0]?.markdown ?? "" },
      blocks: legacyBlocksFor(scenario.tabs.tabs[0]?.markdown ?? "", {
        content: scenario.tabs.tabs[0]?.blocks[0]?.content ?? "",
        id: scenario.tabs.sharedBlockId,
      }),
    },
    { map, mintNodeId: mint },
  );
  assert.equal(reused.ok, true, reused.ok ? "" : JSON.stringify(reused.error));
  if (reused.ok) {
    assert.equal(docV2NodeIdOfLegacyBlockInMap(reused.value.map, "main", scenario.tabs.sharedBlockId), mainNode);
    assert.equal(docV2NodeIdOfLegacyBlockInMap(reused.value.map, "notas", scenario.tabs.sharedBlockId), notasNode);
  }
});

test("preserves tasks, separators, hard breaks, nested lists and Unicode line endings", () => {
  const tasks = convertText("- [ ] uno\n- [x] dos\n- [X] tres\n");
  assert.equal(tasks.ok, true, tasks.ok ? "" : JSON.stringify(tasks.error));
  if (!tasks.ok) return;
  const list = tasks.value.state.doc.content[0];
  assert.ok(list !== undefined && list.type === "taskList");
  if (list?.type === "taskList") {
    assert.deepEqual(
      list.content.map((item) => item.attrs.checked),
      [false, true, true],
    );
    const legacyIds = Object.keys(tasks.value.mappedBlocks);
    assert.equal(legacyIds.length, 3);
    for (const legacyId of legacyIds) {
      const nodeId = docV2NodeIdOfLegacyBlockInMap(tasks.value.map, "main", legacyId);
      assert.ok(nodeId !== null);
      assert.equal(
        list.content.some((item) => item.attrs.nodeId === nodeId),
        true,
      );
    }
  }
  const nested = convertText("- [ ] uno\n  - [x] dos\n- [ ] tres\n");
  assert.equal(nested.ok, true);
  if (nested.ok) {
    const projected = projectMarkdown(nested.value.state);
    assert.equal(projected.markdown, "- [ ] uno\n  - [x] dos\n- [ ] tres\n");
    const again = convertText(projected.markdown);
    assert.equal(again.ok, true);
    if (again.ok) assert.equal(projectMarkdown(again.value.state).markdown, projected.markdown);
  }
  const mixed = convertText("- [ ] tarea\n- normal\n");
  assert.equal(mixed.ok, true);
  if (mixed.ok) {
    assert.deepEqual(
      mixed.value.state.doc.content.map((node) => node.type),
      ["taskList", "bulletList"],
    );
  }
  const rules = convertText("Antes\n\n---\n\n***\n\nDespués\n");
  assert.equal(rules.ok, true);
  if (rules.ok) {
    assert.deepEqual(
      rules.value.state.doc.content.map((node) => node.type),
      ["paragraph", "horizontalRule", "horizontalRule", "paragraph"],
    );
    const projected = projectMarkdown(rules.value.state);
    assert.equal(projected.markdown, "Antes\n\n---\n\n---\n\nDespués\n");
  }
  const breaks = convertText("line1  \nline2\\\nline3\n");
  assert.equal(breaks.ok, true);
  if (breaks.ok) {
    const paragraph = breaks.value.state.doc.content[0];
    assert.ok(paragraph !== undefined && paragraph.type === "paragraph");
    if (paragraph?.type === "paragraph") {
      assert.deepEqual(
        paragraph.content.map((node) => node.type),
        ["text", "hardBreak", "text", "hardBreak", "text"],
      );
    }
    assert.equal(projectMarkdown(breaks.value.state).markdown, "line1\\\nline2\\\nline3\n");
  }
  const ordered = convertText("3. tres\n4. cuatro\n");
  assert.equal(ordered.ok, true);
  if (ordered.ok) {
    const listNode = ordered.value.state.doc.content[0];
    assert.ok(listNode !== undefined && listNode.type === "orderedList");
    if (listNode?.type === "orderedList") assert.equal(listNode.attrs.start, 3);
    assert.equal(projectMarkdown(ordered.value.state).markdown, "3. tres\n4. cuatro\n");
  }
  const quote = convertText("> cita uno\n>\n> cita dos\n");
  assert.equal(quote.ok, true);
  if (quote.ok) {
    assert.equal(quote.value.state.doc.content[0]?.type, "blockquote");
    assert.equal(projectMarkdown(quote.value.state).markdown, "> cita uno\n>\n> cita dos\n");
  }
  const unicode = convertText("# título ñ\n\ncafé cafe\u0301 🎯 a\u200bb\n\n[título](#título-ñ)\n");
  assert.equal(unicode.ok, true);
  if (unicode.ok) {
    assert.equal(textContentOf(unicode.value.state).includes("cafe\u0301"), true);
    assert.equal(textContentOf(unicode.value.state).includes("a\u200bb"), true);
    const projected = projectMarkdown(unicode.value.state);
    assert.equal(projected.markdown.includes("# título ñ"), true);
    assert.equal(projected.markdown.includes("[título](#título-ñ)"), true);
  }
  const code = convertText("```ts\nconst x = 1;\n```\n\n```mermaid\nflowchart LR\n```\n");
  assert.equal(code.ok, true);
  if (code.ok) {
    assert.deepEqual(
      code.value.state.doc.content.map((node) => node.type),
      ["codeBlock", "mermaidBlock"],
    );
    assert.equal(
      projectMarkdown(code.value.state).markdown,
      "```ts\nconst x = 1;\n```\n\n```mermaid\nflowchart LR\n```\n",
    );
  }
});

test("preserves representable image and table alignment and declares every projection loss", () => {
  const imageSha = sha256(docsV2FixtureBytes("image.png"));
  const resolved = convertText('![Portada sintética](image.png "Portada")\n', {
    assets: { "image.png": { sha256: imageSha, alignment: "center", width: 640 } },
  });
  assert.equal(resolved.ok, true, resolved.ok ? "" : JSON.stringify(resolved.error));
  if (!resolved.ok) return;
  const image = resolved.value.state.doc.content[0];
  assert.ok(image !== undefined && image.type === "image");
  if (image?.type !== "image") return;
  assert.deepEqual(image.attrs, {
    nodeId: image.attrs.nodeId,
    kind: "asset",
    sha256: imageSha,
    alt: "Portada sintética",
    caption: "Portada",
    width: 640,
    alignment: "center",
  });
  const projection = projectMarkdown(resolved.value.state);
  assert.deepEqual(
    projection.losses.map((loss) => `${loss.kind}:${loss.reason}`),
    [
      "image_asset:asset_sha256_locator_not_source_url",
      "image_alignment:alignment_not_represented_in_gfm",
      "image_width:width_not_represented_in_gfm",
    ],
  );
  assert.equal(projection.markdown.includes(`artiflow-asset://${imageSha}`), true);
  const again = convertText(projection.markdown);
  assert.equal(again.ok, true);
  if (again.ok) {
    const lost = again.value.state.doc.content[0] as DocV2ImageNode | undefined;
    assert.equal(lost?.attrs.sha256, imageSha);
    assert.equal(lost?.attrs.alignment, null);
    assert.equal(lost?.attrs.width, null);
  }
  const unresolved = convertText("![Portada](image.png)\n");
  assert.equal(unresolved.ok, false);
  if (!unresolved.ok) {
    assert.equal(unresolved.error.reason, "unresolved_image");
    assert.equal(unresolved.error.line, 1);
  }
  const inline = convertText("hola ![alt](image.png) fin\n", { assets: imageResolver() });
  assert.equal(inline.ok, false);
  if (!inline.ok) assert.equal(inline.error.reason, "inline_image_not_representable");
  const table = convertText("| A | B |\n| :--- | ---: |\n| x | **y** |\n");
  assert.equal(table.ok, true);
  if (!table.ok) return;
  const tableNode = table.value.state.doc.content[0];
  assert.ok(tableNode !== undefined && tableNode.type === "table");
  if (tableNode?.type === "table") {
    assert.deepEqual(
      tableNode.attrs.columns.map((column) => column.alignment ?? null),
      ["left", "right"],
    );
  }
  assert.deepEqual(projectMarkdown(table.value.state).losses, []);
  const withSemantics = convertText("| A | B |\n| :--- | ---: |\n| x | y |\n");
  assert.equal(withSemantics.ok, true);
  if (withSemantics.ok) {
    const semanticTable = withSemantics.value.state.doc.content[0];
    assert.ok(semanticTable !== undefined && semanticTable.type === "table");
    if (semanticTable?.type === "table") {
      semanticTable.attrs.columns[1] = {
        key: "tampered",
        label: "B",
        type: "formula",
        formula: "[c1]",
        alignment: "right",
      };
      const projectionWithFormula = projectMarkdown(withSemantics.value.state);
      assert.equal(
        projectionWithFormula.losses.some(
          (loss) => loss.kind === "table_column" && loss.nodeId === semanticTable.attrs.nodeId,
        ),
        true,
      );
    }
  }
});

test("rejects non-representable constructs, invalid bytes, invalid blocks and limits without mutating inputs", () => {
  const html = convertText('<div align="center">x</div>\n');
  assert.equal(html.ok, false);
  if (!html.ok) {
    assert.equal(html.error.code, "doc_invalid");
    assert.equal(html.error.reason, "unsupported_markdown_construct");
    assert.equal(html.error.detail?.construct, "html_block");
  }
  const inlineHtml = convertText("hola <span>x</span> fin\n");
  assert.equal(inlineHtml.ok, false);
  if (!inlineHtml.ok) assert.equal(inlineHtml.error.detail?.construct, "html_inline");
  const surrogate = convertText("ok \ud800 bad\n");
  assert.equal(surrogate.ok, false);
  if (!surrogate.ok) assert.equal(surrogate.error.reason, "invalid_unicode");
  const control = convertText("ok \u0000 bad\n");
  assert.equal(control.ok, false);
  if (!control.ok) assert.equal(control.error.reason, "invalid_character");
  const wrongBytes = convertGfmMarkdownToDocV2({
    artifactId: ARTIFACT_ID,
    tabId: "main",
    document: { formatVersion: 1, text: "# Hola\n" },
    sourceBytes: new TextEncoder().encode("# Otro\n"),
  });
  assert.equal(wrongBytes.ok, false);
  if (!wrongBytes.ok) assert.equal(wrongBytes.error.reason, "invalid_v1_document");
  const invalidBytes = convertGfmMarkdownToDocV2({
    artifactId: ARTIFACT_ID,
    tabId: "main",
    document: { formatVersion: 1, text: "# Hola\n" },
    sourceBytes: new Uint8Array([0xff, 0xfe]),
  });
  assert.equal(invalidBytes.ok, false);
  if (!invalidBytes.ok) assert.equal(invalidBytes.error.reason, "invalid_v1_document");
  const wrongVersion = convertGfmMarkdownToDocV2({
    artifactId: ARTIFACT_ID,
    tabId: "main",
    document: { formatVersion: 3, text: "# Hola\n" },
  });
  assert.equal(wrongVersion.ok, false);
  if (!wrongVersion.ok) assert.equal(wrongVersion.error.code, "unsupported_document_version");
  const badBlocks = convertGfmMarkdownToDocV2({
    artifactId: ARTIFACT_ID,
    tabId: "main",
    document: { formatVersion: 1, text: "# Hola\n\nTexto.\n" },
    blocks: [{ id: "b_00000001", kind: "heading", content: "# Otro" }],
  });
  assert.equal(badBlocks.ok, false);
  if (!badBlocks.ok) assert.equal(badBlocks.error.reason, "block_mismatch");
  const duplicateBlocks = convertText("# Hola\n\nTexto.\n", {}, [
    { id: "b_00000001", kind: "heading", content: "# Hola" },
    { id: "b_00000001", kind: "paragraph", content: "Texto." },
  ]);
  assert.equal(duplicateBlocks.ok, false);
  if (!duplicateBlocks.ok) assert.equal(duplicateBlocks.error.reason, "duplicate_block_id");
  const limitInput = deepFreeze({
    artifactId: ARTIFACT_ID,
    tabId: "main",
    document: { formatVersion: 1, text: "# A\n\nB\n" },
    blocks: legacyBlocksFor("# A\n\nB\n"),
  });
  const limited = convertGfmMarkdownToDocV2(limitInput, { mintNodeId: deterministicMint(), limits: { maxNodes: 1 } });
  assert.equal(limited.ok, false);
  if (!limited.ok) {
    assert.equal(limited.error.reason, "validation_failed");
    assert.equal(limited.error.validation?.reason, "limit_exceeded");
    assert.equal(limited.error.validation?.detail?.limit, "maxNodes");
  }
  const base = convertText("# Hola\n\nTexto.\n");
  assert.equal(base.ok, true);
  if (!base.ok) return;
  const frozenMap = deepFreeze(JSON.parse(JSON.stringify(base.value.map)) as DocV2ConversionMap);
  const unmappable = convertGfmMarkdownToDocV2(
    {
      artifactId: ARTIFACT_ID,
      tabId: "main",
      document: { formatVersion: 1, text: "# Hola\n\nTexto.\n" },
      blocks: [{ id: "b_00000001", kind: "heading", content: "# Hola" }],
    },
    { map: frozenMap, mintNodeId: deterministicMint(50) },
  );
  assert.equal(unmappable.ok, false);
  assert.equal(canonicalDocV2ConversionMap(frozenMap), canonicalDocV2ConversionMap(base.value.map));
});

test("validates the conversion map contract, inversion and cross-tab identity rules", () => {
  const scenario = docsV2Scenarios();
  const mint = deterministicMint();
  let map: DocV2ConversionMap | undefined;
  for (const tab of scenario.tabs.tabs) {
    const blocks = legacyBlocksFor(tab.markdown, {
      content: tab.blocks[0]?.content ?? "",
      id: scenario.tabs.sharedBlockId,
    });
    const result = convertGfmMarkdownToDocV2(
      {
        artifactId: scenario.artifactId,
        tabId: tab.tabId,
        document: { formatVersion: 1, text: tab.markdown },
        blocks,
      },
      { ...(map === undefined ? {} : { map }), mintNodeId: mint },
    );
    assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.error));
    if (result.ok) map = result.value.map;
  }
  assert.ok(map !== undefined);
  if (map === undefined) return;
  assert.equal(validateDocV2ConversionMap(map).ok, true);
  const wrongArtifact = convertGfmMarkdownToDocV2(
    {
      artifactId: "11111111-1111-4111-8111-111111111111",
      tabId: "main",
      document: { formatVersion: 1, text: "# Otro\n" },
      blocks: legacyBlocksFor("# Otro\n"),
    },
    { map },
  );
  assert.equal(wrongArtifact.ok, false);
  if (!wrongArtifact.ok) assert.equal(wrongArtifact.error.reason, "map_conflict");
  const tampered = JSON.parse(JSON.stringify(map)) as DocV2ConversionMap;
  const mainRecord = tampered.tabs.main;
  const notasRecord = tampered.tabs.notas;
  assert.ok(mainRecord !== undefined && notasRecord !== undefined);
  const shared = mainRecord?.legacy.bToN[scenario.tabs.sharedBlockId];
  if (shared !== undefined) {
    tampered.tabs.notas = {
      ...(tampered.tabs.notas as NonNullable<typeof tampered.tabs.notas>),
      legacy: {
        ...(tampered.tabs.notas as NonNullable<typeof tampered.tabs.notas>).legacy,
        nodeIds: [...(tampered.tabs.notas as NonNullable<typeof tampered.tabs.notas>).legacy.nodeIds, shared].sort(),
      },
    };
  }
  assert.equal(validateDocV2ConversionMap(tampered).ok, false);
  const brokenBijection = JSON.parse(JSON.stringify(map)) as DocV2ConversionMap;
  brokenBijection.tabs.main = {
    ...(brokenBijection.tabs.main as NonNullable<typeof brokenBijection.tabs.main>),
    legacy: {
      ...(brokenBijection.tabs.main as NonNullable<typeof brokenBijection.tabs.main>).legacy,
      nToB: {},
    },
  };
  assert.equal(validateDocV2ConversionMap(brokenBijection).ok, false);
  const brokenSource = JSON.parse(JSON.stringify(map)) as DocV2ConversionMap;
  brokenSource.tabs.main = {
    ...(brokenSource.tabs.main as NonNullable<typeof brokenSource.tabs.main>),
    source: {
      ...(brokenSource.tabs.main as NonNullable<typeof brokenSource.tabs.main>).source,
      sha256: "0".repeat(64),
    },
  };
  assert.equal(validateDocV2ConversionMap(brokenSource).ok, false);
  const brokenBoundary = JSON.parse(JSON.stringify(map)) as DocV2ConversionMap;
  brokenBoundary.tabs.main = {
    ...(brokenBoundary.tabs.main as NonNullable<typeof brokenBoundary.tabs.main>),
    boundary: { sourceSeq: -1, boundarySeq: null },
  };
  assert.equal(validateDocV2ConversionMap(brokenBoundary).ok, false);
  const brokenOrigin = JSON.parse(JSON.stringify(map)) as DocV2ConversionMap;
  (brokenOrigin.tabs.main as { origin: string }).origin = "legacy-text";
  assert.equal(validateDocV2ConversionMap(brokenOrigin).ok, false);
  const brokenBase64 = JSON.parse(JSON.stringify(map)) as DocV2ConversionMap;
  brokenBase64.tabs.main = {
    ...(brokenBase64.tabs.main as NonNullable<typeof brokenBase64.tabs.main>),
    source: {
      ...(brokenBase64.tabs.main as NonNullable<typeof brokenBase64.tabs.main>).source,
      bytesBase64: "***",
    },
  };
  assert.equal(validateDocV2ConversionMap(brokenBase64).ok, false);
  const repeatedLegacy = Object.values(map.tabs).map((tab) => tab.legacy.bToN[scenario.tabs.sharedBlockId]);
  assert.equal(repeatedLegacy.length, 2);
  assert.equal(
    repeatedLegacy.every((value) => typeof value === "string"),
    true,
  );
  assert.notEqual(repeatedLegacy[0], repeatedLegacy[1]);
});

test("projects pipe inside table code spans without corrupting GFM tables across cycles", () => {
  const source = "| `a\\|b` |\n| --- |\n| x |\n";
  const converted = convertText(source);
  assert.equal(converted.ok, true, converted.ok ? "" : JSON.stringify(converted.error));
  if (!converted.ok) return;
  const projection = projectMarkdown(converted.value.state);
  assert.equal(projection.markdown, source);
  assert.deepEqual(projection.losses, []);
  const gfm = markdown.parse(projection.markdown) as { content?: Array<{ type?: string }> };
  assert.equal(gfm.content?.[0]?.type, "table");
  const reparsed = convertText(projection.markdown);
  assert.equal(reparsed.ok, true, reparsed.ok ? "" : JSON.stringify(reparsed.error));
  if (!reparsed.ok) return;
  let state = converted.value.state;
  let current = projection.markdown;
  for (let cycle = 0; cycle < 4; cycle += 1) {
    const next = projectMarkdown(state);
    assert.equal(next.markdown, current, `cycle ${cycle}`);
    assert.deepEqual(next.losses, []);
    const parsed = convertText(next.markdown);
    assert.equal(parsed.ok, true, parsed.ok ? "" : JSON.stringify(parsed.error));
    if (!parsed.ok) return;
    state = parsed.value.state;
    current = next.markdown;
  }
  const table = state.doc.content[0];
  assert.ok(table !== undefined && table.type === "table");
  if (table?.type === "table") {
    const headerCell = table.content[0]?.content[0];
    const paragraph = headerCell?.content[0];
    assert.ok(paragraph !== undefined && paragraph.type === "paragraph");
    if (paragraph?.type === "paragraph") {
      assert.deepEqual(paragraph.content, [{ type: "text", text: "a|b", marks: [{ type: "code" }] }]);
    }
  }
  const literalBackslash = convertText("| `a\\\\|b` |\n| --- |\n| x |\n");
  assert.equal(literalBackslash.ok, true, literalBackslash.ok ? "" : JSON.stringify(literalBackslash.error));
  if (literalBackslash.ok) {
    let literalState = literalBackslash.value.state;
    let literalMarkdown = projectMarkdown(literalState).markdown;
    for (let cycle = 0; cycle < 3; cycle += 1) {
      const parsed = convertText(literalMarkdown);
      assert.equal(parsed.ok, true, parsed.ok ? "" : JSON.stringify(parsed.error));
      if (!parsed.ok) return;
      literalState = parsed.value.state;
      const next = projectMarkdown(literalState);
      assert.equal(next.markdown, literalMarkdown, `literal backslash cycle ${cycle}`);
    }
    const literalTable = literalState.doc.content[0];
    assert.ok(literalTable !== undefined && literalTable.type === "table");
    if (literalTable?.type === "table") {
      const paragraph = literalTable.content[0]?.content[0]?.content[0];
      assert.ok(paragraph !== undefined && paragraph.type === "paragraph");
      if (paragraph?.type === "paragraph") {
        assert.deepEqual(paragraph.content, [{ type: "text", text: "a\\|b", marks: [{ type: "code" }] }]);
      }
    }
  }
});

test("escapes literal dash and equals lines so projection does not create rules or setext headings", () => {
  const ids = deterministicMint(500);
  const paragraph = (text: string) => ({
    type: "paragraph" as const,
    attrs: { nodeId: ids() },
    content: [{ type: "text" as const, text }],
  });
  const state: DocV2State = {
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        paragraph("abc"),
        paragraph("---"),
        paragraph("==="),
        {
          type: "paragraph",
          attrs: { nodeId: ids() },
          content: [{ type: "text", text: "abc" }, { type: "hardBreak" }, { type: "text", text: "===" }],
        },
        {
          type: "paragraph",
          attrs: { nodeId: ids() },
          content: [{ type: "text", text: "abc" }, { type: "hardBreak" }, { type: "text", text: "---" }],
        },
        { type: "horizontalRule", attrs: { nodeId: ids() } },
        { type: "heading", attrs: { nodeId: ids(), level: 2 }, content: [{ type: "text", text: "Título" }] },
      ],
    },
  };
  const projection = projectMarkdown(state);
  assert.equal(projection.markdown.includes("\n---\n"), true);
  const gfm = markdown.parse(projection.markdown) as {
    content?: Array<{ type?: string; attrs?: { level?: number }; content?: Array<{ type?: string; text?: string }> }>;
  };
  const types = (gfm.content ?? []).map((node) => node.type);
  assert.deepEqual(types, [
    "paragraph",
    "paragraph",
    "paragraph",
    "paragraph",
    "paragraph",
    "horizontalRule",
    "heading",
  ]);
  assert.equal(gfm.content?.[1]?.content?.[0]?.text, "---");
  assert.equal(gfm.content?.[2]?.content?.[0]?.text, "===");
  assert.deepEqual(
    gfm.content?.[3]?.content?.map((node) => node.type),
    ["text", "hardBreak", "text"],
  );
  assert.equal(gfm.content?.[3]?.content?.[2]?.text, "===");
  assert.equal(gfm.content?.[4]?.content?.[2]?.text, "---");
  assert.equal(gfm.content?.[6]?.attrs?.level, 2);
  assert.equal(gfm.content?.[6]?.content?.[0]?.text, "Título");
  let current = projection.markdown;
  for (let cycle = 0; cycle < 4; cycle += 1) {
    const parsed = convertText(current);
    assert.equal(parsed.ok, true, parsed.ok ? "" : JSON.stringify(parsed.error));
    if (!parsed.ok) return;
    const next = projectMarkdown(parsed.value.state);
    assert.equal(next.markdown, current, `cycle ${cycle}`);
    current = next.markdown;
  }
  const reparsed = convertText(current);
  assert.equal(reparsed.ok, true);
  if (reparsed.ok) {
    assert.deepEqual(
      reparsed.value.state.doc.content.map((node) => node.type),
      ["paragraph", "paragraph", "paragraph", "paragraph", "paragraph", "horizontalRule", "heading"],
    );
  }
});

test("normalizes image alt escapes and keeps them stable across repeated cycles", () => {
  const imageSha = sha256(docsV2FixtureBytes("image.png"));
  const assets = { "image.png": { sha256: imageSha } };
  const converted = convertText("![a\\]b](image.png)\n", { assets });
  assert.equal(converted.ok, true, converted.ok ? "" : JSON.stringify(converted.error));
  if (!converted.ok) return;
  const image = converted.value.state.doc.content[0];
  assert.ok(image !== undefined && image.type === "image");
  if (image?.type !== "image") return;
  assert.equal(image.attrs.alt, "a]b");
  const projection = projectMarkdown(converted.value.state);
  assert.equal(projection.markdown, `![a\\]b](artiflow-asset://${imageSha})\n`);
  const gfm = markdown.parse(projection.markdown) as { content?: unknown[] };
  const findImage = (node: unknown): { type?: string; attrs?: { alt?: string } } | null => {
    if (typeof node !== "object" || node === null) return null;
    const record = node as { type?: string; attrs?: { alt?: string }; content?: unknown[] };
    if (record.type === "image") return record;
    for (const child of record.content ?? []) {
      const found = findImage(child);
      if (found !== null) return found;
    }
    return null;
  };
  const gfmImage = (gfm.content ?? []).map(findImage).find((node) => node !== null) ?? null;
  assert.equal(gfmImage?.attrs?.alt, "a]b");
  let current = projection.markdown;
  let state = converted.value.state;
  for (let cycle = 0; cycle < 4; cycle += 1) {
    const parsed = convertText(current);
    assert.equal(parsed.ok, true, parsed.ok ? "" : JSON.stringify(parsed.error));
    if (!parsed.ok) return;
    const nextImage = parsed.value.state.doc.content[0];
    assert.ok(nextImage !== undefined && nextImage.type === "image");
    if (nextImage?.type === "image") assert.equal(nextImage.attrs.alt, "a]b");
    const next = projectMarkdown(parsed.value.state);
    assert.equal(next.markdown, current, `cycle ${cycle}`);
    state = parsed.value.state;
    current = next.markdown;
  }
  assert.ok(state.doc.content[0]?.type === "image");
  const literal = convertText("![a\\\\b [x]](image.png)\n", { assets });
  assert.equal(literal.ok, true, literal.ok ? "" : JSON.stringify(literal.error));
  if (literal.ok) {
    const literalImage = literal.value.state.doc.content[0];
    assert.ok(literalImage !== undefined && literalImage.type === "image");
    if (literalImage?.type === "image") assert.equal(literalImage.attrs.alt, "a\\b [x]");
    let literalCurrent = projectMarkdown(literal.value.state).markdown;
    for (let cycle = 0; cycle < 3; cycle += 1) {
      const parsed = convertText(literalCurrent);
      assert.equal(parsed.ok, true, parsed.ok ? "" : JSON.stringify(parsed.error));
      if (!parsed.ok) return;
      const parsedImage = parsed.value.state.doc.content[0];
      assert.ok(parsedImage !== undefined && parsedImage.type === "image");
      if (parsedImage?.type === "image") assert.equal(parsedImage.attrs.alt, "a\\b [x]");
      const next = projectMarkdown(parsed.value.state).markdown;
      assert.equal(next, literalCurrent, `literal cycle ${cycle}`);
      literalCurrent = next;
    }
  }
  const literals = convertText("Texto literal con \\\\ y \\[corchetes\\] y `a|b\\\\c` [x]\n");
  assert.equal(literals.ok, true, literals.ok ? "" : JSON.stringify(literals.error));
  if (literals.ok) {
    let literalText = projectMarkdown(literals.value.state).markdown;
    for (let cycle = 0; cycle < 3; cycle += 1) {
      const parsed = convertText(literalText);
      assert.equal(parsed.ok, true, parsed.ok ? "" : JSON.stringify(parsed.error));
      if (!parsed.ok) return;
      const next = projectMarkdown(parsed.value.state).markdown;
      assert.equal(next, literalText, `text literal cycle ${cycle}`);
      literalText = next;
    }
    assert.equal(textContentOf(literals.value.state).includes("[corchetes]"), true);
    assert.equal(textContentOf(literals.value.state).includes("\\"), true);
    const gfmLiteral = markdown.parse(projectMarkdown(literals.value.state).markdown) as { content?: unknown[] };
    const literalTexts: string[] = [];
    const collectText = (node: unknown): void => {
      if (typeof node !== "object" || node === null) return;
      const record = node as { type?: string; text?: string; content?: unknown[] };
      if (typeof record.text === "string") literalTexts.push(record.text);
      for (const child of record.content ?? []) collectText(child);
    };
    for (const child of gfmLiteral.content ?? []) collectText(child);
    assert.equal(literalTexts.join("").includes("[corchetes]"), true);
    assert.equal(literalTexts.join("").includes("\\"), true);
  }
});

type GfmNode = { type?: string; text?: string; content?: GfmNode[] };

const normalizeDocNode = (node: unknown): unknown => {
  if (typeof node !== "object" || node === null) return node;
  const record = node as Record<string, unknown>;
  const attrs = record.attrs;
  const normalizedAttrs =
    typeof attrs === "object" && attrs !== null
      ? Object.fromEntries(Object.entries(attrs as Record<string, unknown>).filter(([key]) => key !== "nodeId"))
      : attrs;
  const content = Array.isArray(record.content) ? record.content.map((child) => normalizeDocNode(child)) : undefined;
  return {
    type: record.type,
    ...(normalizedAttrs === undefined ? {} : { attrs: normalizedAttrs }),
    ...(record.text === undefined ? {} : { text: record.text }),
    ...(record.marks === undefined ? {} : { marks: record.marks }),
    ...(content === undefined ? {} : { content }),
  };
};

test("preserves leading paragraph spaces and tabs across projection and GFM reparse", () => {
  const ids = deterministicMint(700);
  const paragraph = (content: DocV2State["doc"]["content"][number]["type"] extends never ? never : unknown) => ({
    type: "paragraph" as const,
    attrs: { nodeId: ids() },
    content: content as DocV2State["doc"]["content"][number] extends { content?: infer C } ? NonNullable<C> : never,
  });
  const text = (value: string, marks?: { type: "bold" } | { type: "italic" }) => ({
    type: "text" as const,
    text: value,
    ...(marks === undefined ? {} : { marks: [marks] }),
  });
  const leading = [" a", "  a", "   a", "    a", "     a", "\ta", "\t\ta", " \t a", "  \t  a"];
  const state: DocV2State = {
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        ...leading.map((value) => paragraph([text(value)])),
        paragraph([text("  "), text("bold", { type: "bold" })]),
        paragraph([text("  bold", { type: "bold" })]),
        paragraph([text("    italic", { type: "italic" })]),
        {
          type: "paragraph",
          attrs: { nodeId: ids() },
          content: [text("head"), { type: "hardBreak" }, text("    after"), { type: "hardBreak" }, text("\t\ttab")],
        },
        paragraph([text("soft\n   next\n\tline")]),
        {
          type: "blockquote",
          attrs: { nodeId: ids() },
          content: [
            paragraph([text("    quoted")]),
            paragraph([text("q"), { type: "hardBreak" }, text("  after break")]),
          ],
        },
        {
          type: "codeBlock",
          attrs: { nodeId: ids(), language: "ts" },
          content: [{ type: "text", text: "    indented\n\ttabbed\nconst x = 1;" }],
        },
        {
          type: "blockquote",
          attrs: { nodeId: ids() },
          content: [
            {
              type: "codeBlock",
              attrs: { nodeId: ids(), language: null },
              content: [{ type: "text", text: "  literal code" }],
            },
          ],
        },
      ],
    },
  };
  const expected = normalizeDocNode(state.doc);
  let current = state;
  let markdownOutput = "";
  for (let cycle = 0; cycle < 4; cycle += 1) {
    const projection = projectMarkdown(current);
    assert.deepEqual(projection.losses, []);
    if (cycle === 0) markdownOutput = projection.markdown;
    else assert.equal(projection.markdown, markdownOutput, `cycle ${cycle} markdown stable`);
    assert.equal(projection.markdown.includes("&amp;"), false);
    const gfm = markdown.parse(projection.markdown) as {
      content?: Array<{ type?: string; content?: GfmNode[] }>;
    };
    assert.equal(gfm.content?.[0]?.type, "paragraph");
    assert.equal(gfm.content?.[0]?.content?.[0]?.text, " a");
    assert.equal(gfm.content?.[3]?.content?.[0]?.text, "    a");
    assert.equal(gfm.content?.[4]?.content?.[0]?.text, "     a");
    assert.equal(gfm.content?.[5]?.content?.[0]?.text, "\ta");
    assert.equal(gfm.content?.[7]?.content?.[0]?.text, " \t a");
    assert.equal(gfm.content?.[8]?.content?.[0]?.text, "  \t  a");
    assert.equal(gfm.content?.[9]?.type, "paragraph");
    assert.equal(gfm.content?.[10]?.type, "paragraph");
    assert.equal(gfm.content?.[11]?.type, "paragraph");
    const blockquote = gfm.content?.[leading.length + 5];
    assert.equal(blockquote?.type, "blockquote");
    assert.equal(blockquote?.content?.[0]?.type, "paragraph");
    assert.equal(blockquote?.content?.[0]?.content?.[0]?.text, "    quoted");
    assert.equal(blockquote?.content?.[1]?.content?.[2]?.text, "  after break");
    const code = gfm.content?.[leading.length + 6];
    assert.equal(code?.type, "codeBlock");
    const parsed = convertText(projection.markdown);
    assert.equal(parsed.ok, true, parsed.ok ? "" : JSON.stringify(parsed.error));
    if (!parsed.ok) return;
    assert.deepEqual(normalizeDocNode(parsed.value.state.doc), expected, `cycle ${cycle} structure and text`);
    current = parsed.value.state;
  }
  assert.equal(markdownOutput.includes("\n    a\n"), false);
  assert.equal(markdownOutput.includes("&#32;"), true);
  assert.equal(markdownOutput.includes("&#9;"), true);
  assert.equal(markdownOutput.includes("```ts\n    indented\n\ttabbed\nconst x = 1;\n```"), true);
  assert.equal(markdownOutput.includes("> ```\n>   literal code\n> ```"), true);
});

test("keeps accessible plain alt text, declares imported emphasis formatting loss and preserves literal asterisks", () => {
  const imageSha = sha256(docsV2FixtureBytes("image.png"));
  const assets = { "image.png": { sha256: imageSha } };
  const emphasized = convertText("![*a*](image.png)\n", { assets });
  assert.equal(emphasized.ok, true, emphasized.ok ? "" : JSON.stringify(emphasized.error));
  if (!emphasized.ok) return;
  const emphasizedImage = emphasized.value.state.doc.content[0];
  assert.ok(emphasizedImage !== undefined && emphasizedImage.type === "image");
  if (emphasizedImage?.type !== "image") return;
  assert.equal(emphasizedImage.attrs.alt, "a");
  assert.equal(
    emphasized.value.losses.some(
      (loss) =>
        loss.nodeId === emphasizedImage.attrs.nodeId &&
        loss.kind === "image_alt_formatting" &&
        loss.reason === "alt_formatting_not_representable",
    ),
    true,
  );
  const emphasizedProjection = projectMarkdown(emphasized.value.state);
  assert.equal(emphasizedProjection.markdown, `![a](artiflow-asset://${imageSha})\n`);
  const combined = convertText("![**a** _b_ ~~c~~](image.png)\n", { assets });
  assert.equal(combined.ok, true, combined.ok ? "" : JSON.stringify(combined.error));
  if (combined.ok) {
    const combinedImage = combined.value.state.doc.content[0];
    assert.ok(combinedImage !== undefined && combinedImage.type === "image");
    if (combinedImage?.type === "image") {
      assert.equal(combinedImage.attrs.alt, "a b c");
      assert.equal(
        combined.value.losses.some((loss) => loss.kind === "image_alt_formatting"),
        true,
      );
      assert.equal(projectMarkdown(combined.value.state).markdown.includes("![a b c](artiflow-asset://"), true);
    }
  }
  for (const [source, alt] of [
    ["![a\\*b](image.png)\n", "a*b"],
    ["![a\\*b\\*c](image.png)\n", "a*b*c"],
    ["![**x**](image.png)\n", "x"],
  ] as const) {
    const converted = convertText(source, { assets });
    assert.equal(converted.ok, true, converted.ok ? "" : JSON.stringify(converted.error));
    if (!converted.ok) continue;
    const image = converted.value.state.doc.content[0];
    assert.ok(image !== undefined && image.type === "image");
    if (image?.type !== "image") continue;
    assert.equal(image.attrs.alt, alt);
    const hasFormattingLoss = converted.value.losses.some((loss) => loss.kind === "image_alt_formatting");
    assert.equal(hasFormattingLoss, source.startsWith("![**"), `formatting loss for ${source}`);
    let current = converted.value.state;
    let currentMarkdown = projectMarkdown(current).markdown;
    for (let cycle = 0; cycle < 4; cycle += 1) {
      const reparsed = convertText(currentMarkdown);
      assert.equal(reparsed.ok, true, reparsed.ok ? "" : JSON.stringify(reparsed.error));
      if (!reparsed.ok) break;
      const reparsedImage = reparsed.value.state.doc.content[0];
      assert.ok(reparsedImage !== undefined && reparsedImage.type === "image");
      if (reparsedImage?.type === "image") assert.equal(reparsedImage.attrs.alt, alt, `alt cycle ${cycle}`);
      assert.equal(
        reparsed.value.losses.some((loss) => loss.kind === "image_alt_formatting"),
        false,
        `no formatting loss after normalization for ${source}`,
      );
      const next = projectMarkdown(reparsed.value.state);
      assert.equal(next.markdown, currentMarkdown, `projection cycle ${cycle} for ${source}`);
      current = reparsed.value.state;
      currentMarkdown = next.markdown;
    }
    const gfm = markdown.parse(currentMarkdown) as { content?: Array<{ type?: string }> };
    assert.equal(gfm.content?.[0]?.type, "image");
    const gfmLoss = convertText(currentMarkdown);
    assert.equal(gfmLoss.ok, true);
    if (gfmLoss.ok) {
      const gfmLossImage = gfmLoss.value.state.doc.content[0];
      assert.ok(gfmLossImage !== undefined && gfmLossImage.type === "image");
      if (gfmLossImage?.type === "image") assert.equal(gfmLossImage.attrs.alt, alt);
      assert.equal(
        gfmLoss.value.losses.some((loss) => loss.kind === "image_alt_formatting"),
        false,
      );
    }
  }
});
