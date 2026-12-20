import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { blockAnchorIsCurrent } from "@artiflow/domain/comment-anchors";
import { commentsOnTab } from "@artiflow/domain/comment-tabs";
import { blockHash, reconcileBlocks } from "@artiflow/domain/document-blocks";
import { exportBlocks, renderDocumentExport } from "@artiflow/domain/document-export";
import {
  applyDocumentOperations,
  canonicalBytes,
  canonicalMarkdown,
  documentBlocks,
} from "@artiflow/domain/document-operations";
import { markdown } from "@artiflow/domain/markdown-doc";
import { collabFlushKey } from "../apps/api/src/collab/flush.ts";
import { FREEZE_INTERVAL_MS, FREEZE_OPERATION_THRESHOLD } from "../apps/api/src/domain/documents/service.ts";
import { renderMarkdownFragment, renderShareMarkdown } from "../apps/api/src/viewer/views/markdown.ts";
import {
  docsV2Fixture,
  docsV2FixtureBytes,
  docsV2Scenarios,
  type DocsV2FixtureDocument,
} from "./helpers/docs-v2-fixtures.ts";

type DocNode = {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type?: string; attrs?: Record<string, unknown> }>;
  content?: DocNode[];
};

const linksIn = (node: DocNode): Array<{ text: string; href: string; title: string | null }> => {
  const found: Array<{ text: string; href: string; title: string | null }> = [];
  const walk = (current: DocNode): void => {
    const href = current.marks?.find((mark) => mark.type === "link")?.attrs?.href;
    if (typeof href === "string" && typeof current.text === "string") {
      const title = current.marks?.find((mark) => mark.type === "link")?.attrs?.title;
      found.push({ text: current.text, href, title: typeof title === "string" ? title : null });
    }
    for (const child of current.content ?? []) walk(child);
  };
  walk(node);
  return found;
};

const tablesIn = (node: DocNode): DocNode[] => {
  const found: DocNode[] = [];
  const walk = (current: DocNode): void => {
    if (current.type === "table") found.push(current);
    for (const child of current.content ?? []) walk(child);
  };
  walk(node);
  return found;
};

const UTF8 = new TextDecoder("utf-8", { fatal: true });

test("the docs v2 fixture set is synthetic, decodable UTF-8 and covers every required category", () => {
  const documents: DocsV2FixtureDocument[] = [
    "unicode-shareable.md",
    "links.md",
    "tables.md",
    "alignment.md",
    "navigation.md",
    "publication-initial.md",
    "publication-draft.md",
  ];
  for (const name of documents) {
    const bytes = docsV2FixtureBytes(name);
    assert.equal(UTF8.decode(bytes), docsV2Fixture(name), `${name} decodes as valid UTF-8`);
  }
  const unicode = docsV2Fixture("unicode-shareable.md");
  for (const sample of ["Árbol", "漢字", "العربية", "हिन्दी", "🎯", "\u0301", "\u200b", "Portada sintética"]) {
    assert.equal(unicode.includes(sample), true, `unicode fixture carries ${sample}`);
  }
  const links = docsV2Fixture("links.md");
  assert.equal(links.includes("[detalles](#detalles)"), true);
  assert.equal(links.includes("[título](#título-ñ)"), true);
  assert.equal(links.includes("javascript:alert(1)"), true);
  const tables = docsV2Fixture("tables.md");
  assert.equal(tables.includes("| :--- | :---: | ---: |"), true);
  assert.equal(tables.includes("a \\| b"), true);
  const nav = docsV2Fixture("navigation.md");
  for (const anchor of ["#detalles", "#título-ñ", "#same", "#ausente", "#navegación-sintética"]) {
    assert.equal(nav.includes(anchor), true, `navigation fixture carries ${anchor}`);
  }
  const intent = JSON.parse(docsV2Fixture("alignment-intent.json")) as {
    blocks: Array<{ kind: string; alignment: string; src?: string }>;
  };
  assert.equal(
    intent.blocks.every((block) => ["left", "center", "right"].includes(block.alignment)),
    true,
  );
  assert.equal(
    intent.blocks.some((block) => block.kind === "image" && block.src === "image.png"),
    true,
  );
  const draft = docsV2Fixture("publication-draft.md");
  assert.notEqual(draft, docsV2Fixture("publication-initial.md"));
  assert.equal(draft.includes("Árbol 漢字 🎯"), true);
});

test("the structured scenario fixture keeps valid ids, tabs, moves, conversion, assets and concurrency seeds", () => {
  const scenario = docsV2Scenarios();
  assert.match(scenario.artifactId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(scenario.tabs.tabs.length, 2);
  assert.deepEqual(
    scenario.tabs.tabs.map((tab) => tab.tabId),
    ["main", "notas"],
  );
  for (const tab of scenario.tabs.tabs) {
    assert.equal(tab.blocks.length, 1);
    assert.equal(tab.blocks[0]?.blockId, scenario.tabs.sharedBlockId);
    assert.equal(tab.anchors[0]?.anchor.blockId, scenario.tabs.sharedBlockId);
    const comment = tab.comments[0];
    assert.ok(comment);
    assert.equal(comment.body.length > 0, true);
  }
  for (const id of scenario.offlineIds.valid) assert.match(id, /^n_[0-9a-f]{32}$/);
  assert.equal(scenario.offlineIds.valid.includes(scenario.offlineIds.duplicate), true);
  for (const id of scenario.offlineIds.malformed) assert.doesNotMatch(id, /^n_[0-9a-f]{32}$/);
  assert.equal(scenario.offlineIds.expectedRefusal.code, "doc_invalid");
  assert.equal(scenario.offlineIds.expectedRefusal.cause, "duplicate_node_id");
  assert.equal(scenario.offlineIds.expectedRefusal.atomic, true);
  assert.deepEqual(
    scenario.oppositeMoves.moves.map((move) => `${move.from}->${move.to}`),
    ["main->notas", "notas->main"],
  );
  assert.equal(
    scenario.oppositeMoves.moves.every(
      (move) =>
        move.baseSeq[scenario.oppositeMoves.sourceTabId] === scenario.oppositeMoves.sourceBaseSeq &&
        move.baseSeq[scenario.oppositeMoves.targetTabId] === scenario.oppositeMoves.targetBaseSeq,
    ),
    true,
  );
  assert.equal(scenario.oppositeMoves.expected.loser.code, "concurrent_edit");
  assert.equal(scenario.oppositeMoves.expected.loser.writes, 0);
  assert.equal(scenario.oppositeMoves.expected.deadlock, false);
  assert.deepEqual(
    scenario.conversionBoundary.snapshots.map((snapshot) => snapshot.formatVersion),
    [1, 2],
  );
  assert.deepEqual(Object.keys(scenario.conversionBoundary.expectedTextAt), ["3", "4", "5"]);
  assert.deepEqual(
    scenario.conversionBoundary.restoreChecks.map((check) => check.side),
    ["before-boundary", "after-boundary"],
  );
  assert.equal(
    scenario.conversionBoundary.restoreChecks.every((check) => check.v1BytesUnchanged),
    true,
  );
  const v2Export = scenario.v2DraftExport;
  assert.equal(v2Export.tabId, "main");
  assert.equal(v2Export.formatVersion, 2);
  assert.equal(v2Export.schemaVersion, 1);
  assert.equal(v2Export.sourceSeq, scenario.conversionBoundary.boundarySeq);
  assert.deepEqual(v2Export.doc, scenario.conversionBoundary.snapshots[1]?.doc);
  assert.equal(v2Export.expectedMarkdown.trimEnd(), scenario.conversionBoundary.expectedTextAt["4"]);
  assert.deepEqual(v2Export.allowedFormats, ["markdown", "text", "html", "docx", "pdf"]);
  assert.deepEqual(v2Export.lossyFormats, ["markdown", "text"]);
  const unsupported = scenario.unsupportedVersion;
  assert.equal(unsupported.tabId, "main");
  assert.equal(unsupported.formatVersion, 3);
  assert.equal(unsupported.schemaVersion, 1);
  assert.equal(unsupported.expectedRefusal.code, "unsupported_document_version");
  assert.equal(unsupported.expectedRefusal.formatVersion, 3);
  assert.equal(unsupported.expectedRefusal.atomic, true);
  assert.equal(unsupported.expectedRefusal.writes, 0);
  assert.match(scenario.assetLeak.publicToken, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(scenario.assetLeak.leakedAsset.expectedPublicStatus, 404);
  assert.equal(scenario.assetLeak.allowedAsset.expectedPublicStatus, 200);
  for (const [name, expected] of [
    ["image.png", scenario.assetLeak.leakedAsset.sha256],
    ["image-allowed.png", scenario.assetLeak.allowedAsset.sha256],
  ] as const) {
    const bytes = docsV2FixtureBytes(name);
    assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${name} is a PNG`);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), expected);
  }
  const concurrency = scenario.concurrency;
  assert.equal(concurrency.mcpWrite.idempotencyKey.includes(scenario.artifactId), true);
  assert.equal(concurrency.mcpWrite.idempotencyKey.includes(`:${concurrency.tabId}:${concurrency.baseSeq}:`), true);
  assert.equal(concurrency.yjsFlush.idempotencyKey.startsWith("doc2-collab:"), true);
  assert.equal(concurrency.restartBetweenCommitAndAck.expectedReplayed, true);
  assert.equal(concurrency.sameKeyDifferentPayload.expectedRefusal, "request_payload_mismatch");
});

test("unicode fixture survives canonical v1 bytes, editor round-trip and viewer rendering", () => {
  const source = docsV2Fixture("unicode-shareable.md");
  const document = { formatVersion: 1, text: source };
  assert.deepEqual(canonicalBytes(document), new TextEncoder().encode(source));
  assert.equal(UTF8.decode(canonicalBytes(document)), source);
  assert.equal(canonicalMarkdown(document), source);
  const parsed = markdown.parse(source);
  const serialized = markdown.serialize(parsed);
  assert.deepEqual(markdown.parse(serialized), parsed, "the parsed fixture is stable across a second round-trip");
  const serializedJson = JSON.stringify(serialized);
  for (const sample of ["Documento sintético", "Árbol", "漢字", "العربية", "🎯", "Portada sintética"]) {
    assert.equal(JSON.stringify(parsed).includes(sample), true, `editor doc carries ${sample}`);
  }
  assert.equal(parsed.content?.[0]?.type, "heading");
  const rendered = renderMarkdownFragment(serialized);
  for (const expected of [
    "<h1>Documento sintético · Docs v2</h1>",
    "Árbol",
    "漢字",
    "🎯",
    "<table>",
    'style="text-align:center"',
    '<a href="https://example.com/docs">docs</a>',
    '<img src="image.png" alt="Portada sintética" title="Portada">',
  ]) {
    assert.equal(rendered.includes(expected), true, `viewer renders ${expected}`);
  }
  assert.equal(renderShareMarkdown(serialized).includes("<table>"), true);
  assert.equal(serializedJson.includes("café"), false, "the combining sequence stays decomposed");
});

test("GFM link fixture loads as link marks and the viewer neutralizes unsafe schemes", () => {
  const source = docsV2Fixture("links.md");
  const parsed = markdown.parse(source);
  const links = linksIn(parsed as DocNode);
  const byHref = new Map(links.map((link) => [link.href, link] as const));
  assert.deepEqual(
    [
      ...new Set(
        links
          .filter((link) =>
            ["https://example.com/docs", "#detalles", "#título-ñ", "./otro.md", "mailto:equipo@example.test"].includes(
              link.href,
            ),
          )
          .map((link) => link.href),
      ),
    ],
    ["https://example.com/docs", "#detalles", "#título-ñ", "./otro.md", "mailto:equipo@example.test"],
  );
  assert.equal(byHref.get("./otro.md")?.title, "Otro documento");
  const serialized = markdown.serialize(parsed);
  assert.equal(serialized.includes("[detalles](#detalles)"), true);
  assert.equal(serialized.includes("[título](#título-ñ)"), true);
  assert.equal(serialized.includes('[otro](./otro.md "Otro documento")'), true);
  assert.deepEqual(markdown.parse(serialized), parsed, "link marks survive serialization");
  const rendered = renderMarkdownFragment(source);
  assert.equal(rendered.includes('<a href="https://example.com/docs">docs</a>'), true);
  assert.equal(rendered.includes('<a href="#detalles">detalles</a>'), true);
  assert.equal(rendered.includes('<a href="#t%C3%ADtulo-%C3%B1">título</a>'), true);
  assert.equal(rendered.includes('href="javascript:'), false);
  assert.equal(rendered.includes('href="data:'), false);
  assert.equal(renderShareMarkdown(source).includes('href="javascript:'), false);
});

test("GFM tables fixture parses with column alignment and serializes back as valid GFM tables", async () => {
  const source = docsV2Fixture("tables.md");
  const parsed = markdown.parse(source);
  const tables = tablesIn(parsed as DocNode);
  assert.equal(tables.length, 2);
  const header = tables[0]?.content?.[0]?.content ?? [];
  assert.deepEqual(
    header.map((cell) => cell.attrs?.align),
    ["left", "center", "right"],
  );
  assert.deepEqual(
    tables[1]?.content?.[0]?.content?.map((cell) => cell.type),
    ["tableHeader"],
  );
  const serialized = markdown.serialize(parsed);
  assert.deepEqual(
    tablesIn(markdown.parse(serialized) as DocNode),
    tables,
    "table structure and alignment survive serialization",
  );
  assert.equal(serialized.split("\n").filter((line) => line.includes("|")).length >= 7, true);
  const tablesExported = exportBlocks(source).filter((block) => block.kind === "table");
  assert.equal(tablesExported.length, 2);
  const first = tablesExported[0];
  assert.ok(first?.kind === "table");
  assert.equal(first.rows.length, 6);
  assert.equal(
    first.rows.every((row) => row.length === 3),
    true,
  );
  assert.equal(first.rows[1]?.[0]?.map((run) => run.text).join(""), "Árbol");
  assert.equal(first.rows[1]?.[1]?.map((run) => run.text).join(""), "🎯 ok");
  assert.equal(first.rows[2]?.[0]?.map((run) => run.text).join(""), "漢字");
  const second = tablesExported[1];
  assert.ok(second?.kind === "table");
  assert.deepEqual(
    second.rows.map((row) => row.length),
    [1],
  );
  assert.equal(second.rows[0]?.[0]?.map((run) => run.text).join(""), "Solo encabezado");
  const rendered = renderMarkdownFragment(source);
  for (const expected of [
    '<th style="text-align:left">Nombre</th>',
    '<th style="text-align:center">Estado</th>',
    '<th style="text-align:right">Importe</th>',
    '<td style="text-align:center">🎯 ok</td>',
    "a | b",
  ]) {
    assert.equal(rendered.includes(expected), true, `viewer renders ${expected}`);
  }
  const html = new TextDecoder().decode(
    await renderDocumentExport({ text: source, format: "html", title: "Tablas GFM" }),
  );
  assert.equal(html.includes("<table>"), true);
  assert.equal(html.includes("Árbol"), true);
  assert.equal(html.includes("漢字"), true);
});

test("alignment fixture keeps baseline markdown stable and the image node carries src, alt and title", () => {
  const source = docsV2Fixture("alignment.md");
  const parsed = markdown.parse(source);
  const serialized = markdown.serialize(parsed);
  assert.deepEqual(markdown.parse(serialized), parsed);
  const nodes: DocNode[] = [
    ...(parsed.content ?? []).map((node) => node as DocNode),
    ...(parsed.content ?? []).flatMap((node) => (node.content ?? []) as DocNode[]),
  ];
  const image = nodes.find((node) => node.type === "image");
  assert.ok(image);
  assert.deepEqual(image.attrs, { src: "image.png", title: "Portada", alt: "Portada sintética" });
  const rendered = renderMarkdownFragment(serialized);
  assert.equal(rendered.includes('<img src="image.png" alt="Portada sintética" title="Portada">'), true);
  assert.equal(rendered.includes("Párrafo base para alinear a la izquierda."), true);
  assert.equal(rendered.includes("<h2>Encabezado con imagen</h2>"), true);
});

test("navigation fixture keeps internal anchors through editor serialization and renders link targets", () => {
  const source = docsV2Fixture("navigation.md");
  const parsed = markdown.parse(source);
  const serialized = markdown.serialize(parsed);
  assert.deepEqual(markdown.parse(serialized), parsed);
  const hrefs = linksIn(parsed as DocNode).map((link) => link.href);
  for (const href of ["#detalles", "#título-ñ", "#same", "#ausente", "#navegación-sintética"]) {
    assert.equal(hrefs.includes(href), true, `navigation link ${href} survives`);
  }
  assert.equal(hrefs.filter((href) => href === "#same").length, 1, "the duplicate heading link stays in the index");
  const rendered = renderMarkdownFragment(serialized);
  assert.equal(rendered.includes('<a href="#detalles">Detalles</a>'), true);
  assert.equal(rendered.includes('<a href="#t%C3%ADtulo-%C3%B1">Título ñ</a>'), true);
  assert.equal(rendered.includes('<a href="#navegaci%C3%B3n-sint%C3%A9tica">volver al inicio</a>'), true);
  assert.equal(rendered.includes("<h2>Título ñ</h2>"), true);
  assert.equal(rendered.split("<h2>Same</h2>").length - 1, 2);
});

test("v1 block identity is per tab with the same b_ id and comments stay scoped by tab", () => {
  const scenario = docsV2Scenarios();
  const reconciled = scenario.tabs.tabs.map((tab) => {
    const blocks = documentBlocks(tab.markdown);
    const shared = blocks.find((block) => block.content === tab.blocks[0]?.content);
    assert.ok(shared, `${tab.tabId} indexes the shared block`);
    assert.equal(shared.kind, "paragraph");
    const previous = blocks.map((block, index) => ({
      id: block.line === shared.line ? scenario.tabs.sharedBlockId : `b_${String(index).padStart(8, "0")}`,
      kind: block.kind,
      ordinal: index,
      line: block.line,
      endLine: block.endLine,
      hash: blockHash(block.content),
      content: block.content,
    }));
    const result = reconcileBlocks(previous, blocks);
    assert.deepEqual(result.minted, []);
    assert.deepEqual(result.deleted, []);
    const kept = result.blocks.find((block) => block.line === shared.line);
    assert.equal(kept?.id, scenario.tabs.sharedBlockId);
    assert.equal(
      blockAnchorIsCurrent(
        shared.content,
        tab.anchors[0]?.anchor ?? { kind: "block", blockId: "", offset: 0, quotedText: "" },
      ),
      true,
    );
    return kept ? [kept.line, kept.id, kept.hash] : null;
  });
  assert.deepEqual(reconciled[0], reconciled[1], "both tabs resolve the same b_ with the same content hash");
  const comments = scenario.tabs.tabs.flatMap((tab) => tab.comments);
  assert.deepEqual(
    commentsOnTab(comments, null).map((comment) => comment.id),
    ["c-main-1"],
  );
  assert.deepEqual(
    commentsOnTab(comments, "notas").map((comment) => comment.id),
    ["c-notas-1"],
  );
});

test("concurrent fixture keys and text diffs are deterministic per tab, base and payload", () => {
  const scenario = docsV2Scenarios();
  const concurrency = scenario.concurrency;
  const key = collabFlushKey({
    artifactId: scenario.artifactId,
    tabId: concurrency.tabId,
    baseSeq: concurrency.baseSeq,
    text: concurrency.yjsFlush.text,
  });
  assert.equal(
    key,
    collabFlushKey({
      artifactId: scenario.artifactId,
      tabId: concurrency.tabId,
      baseSeq: concurrency.baseSeq,
      text: concurrency.yjsFlush.text,
    }),
  );
  assert.notEqual(
    key,
    collabFlushKey({
      artifactId: scenario.artifactId,
      tabId: "notas",
      baseSeq: concurrency.baseSeq,
      text: concurrency.yjsFlush.text,
    }),
  );
  assert.notEqual(
    key,
    collabFlushKey({
      artifactId: scenario.artifactId,
      tabId: concurrency.tabId,
      baseSeq: concurrency.baseSeq + 1,
      text: concurrency.yjsFlush.text,
    }),
  );
  assert.equal(key.includes(`:${concurrency.tabId}:${concurrency.baseSeq}:`), true);
  const replaced = applyDocumentOperations({ formatVersion: 1, text: concurrency.baseText }, [
    { op: "replace_document", text: concurrency.yjsFlush.text },
  ]);
  assert.equal(replaced.ok, true, replaced.ok ? "" : `${replaced.reason} at ${replaced.opIndex}`);
  if (replaced.ok) assert.equal(replaced.value.text, concurrency.yjsFlush.text);
});

test("publication fixture is ordinary v1 markdown and matches the baseline freeze thresholds", () => {
  assert.equal(FREEZE_OPERATION_THRESHOLD, 100);
  assert.equal(FREEZE_INTERVAL_MS, 600_000);
  const initial = docsV2Fixture("publication-initial.md");
  const draft = docsV2Fixture("publication-draft.md");
  assert.notEqual(initial, draft);
  const saved = applyDocumentOperations({ formatVersion: 1, text: initial }, [{ op: "replace_document", text: draft }]);
  assert.equal(saved.ok, true, saved.ok ? "" : `${saved.reason} at ${saved.opIndex}`);
  if (saved.ok) assert.equal(saved.value.text, draft);
  const blocks = documentBlocks(draft);
  assert.equal(
    blocks.some((block) => block.kind === "heading" && block.content.includes("Documento sintético publicado")),
    true,
  );
  assert.equal(
    blocks.some((block) => block.content.includes("Borrador pendiente visible")),
    true,
  );
  const rendered = renderMarkdownFragment(markdown.serialize(markdown.parse(draft)));
  assert.equal(rendered.includes("<h1>Documento sintético publicado</h1>"), true);
  assert.equal(rendered.includes("Árbol 漢字 🎯"), true);
  assert.equal(rendered.includes('<a href="#detalles">detalles</a>'), true);
});
