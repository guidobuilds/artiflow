import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DOC_FORMAT_VERSION,
  DOC_KIND,
  DOC_SCHEMA_VERSION,
  validateDocState,
  type DocBlockNode,
  type DocImageNode,
  type DocParagraphNode,
  type DocState,
} from "@artiflow/domain/doc";
import { diffDocStates, docStateToEditorJson, editorJsonToDocState } from "@artiflow/domain/doc-editor";
import { applyDocOperations, buildAnchorMap } from "@artiflow/domain/doc-operations";
import { renderDocReading, renderDocReadingHtml } from "@artiflow/domain/doc-render";
import { projectMarkdown } from "@artiflow/domain/doc-markdown";
import {
  clampImageWidth,
  findDocNode,
  insertImageBlockAfter,
  replaceImageBlockAsset,
  safeImageLink,
  safeImageSourceUrl,
  setTextAlignment,
  updateImageBlock,
} from "../apps/dashboard/src/document/doc-image-actions.ts";

const id = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

const paragraph = (nodeId: string, text: string, alignment?: string): DocParagraphNode => ({
  type: "paragraph",
  attrs: { nodeId, ...(alignment === undefined ? {} : { alignment: alignment as "center" }) },
  content: text === "" ? [] : [{ type: "text", text }],
});

const image = (nodeId: string, overrides: Record<string, unknown> = {}): DocImageNode =>
  ({
    type: "image",
    attrs: {
      nodeId,
      kind: "asset",
      sha256: SHA_A,
      alt: "Portada",
      caption: "Pie",
      width: 640,
      alignment: "center",
      ...overrides,
    },
  }) as DocImageNode;

const rawState = (content: unknown[]): Record<string, unknown> => ({
  formatVersion: DOC_FORMAT_VERSION,
  kind: DOC_KIND,
  doc: { type: "doc", attrs: { schemaVersion: DOC_SCHEMA_VERSION }, content },
});

const stateOf = (content: unknown[]): DocState => {
  const validated = validateDocState(rawState(content));
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} at ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid state");
  return validated.value;
};

test("paragraph and heading alignment validates canonically and absent alignment keeps old documents byte-identical", () => {
  const plain = stateOf([
    paragraph(id(1), "Base"),
    { type: "heading", attrs: { nodeId: id(2), level: 2 }, content: [{ type: "text", text: "Título" }] },
  ]);
  assert.deepEqual(plain.doc.content[0]?.attrs, { nodeId: id(1) });
  assert.deepEqual(plain.doc.content[1]?.attrs, { nodeId: id(2), level: 2 });

  const centered = stateOf([
    paragraph(id(1), "Centro", "center"),
    {
      type: "heading",
      attrs: { nodeId: id(2), level: 2, alignment: "right" },
      content: [{ type: "text", text: "Der" }],
    },
  ]);
  assert.equal((centered.doc.content[0]!.attrs as { alignment?: string }).alignment, "center");
  assert.equal((centered.doc.content[1]!.attrs as { alignment?: string }).alignment, "right");

  const normalizedLeft = stateOf([
    paragraph(id(1), "Izq", "left"),
    { type: "heading", attrs: { nodeId: id(2), level: 2, alignment: "left" }, content: [] },
  ]);
  assert.equal("alignment" in normalizedLeft.doc.content[0]!.attrs, false);
  assert.equal("alignment" in normalizedLeft.doc.content[1]!.attrs, false);

  for (const value of ["justify", "start", 3, true]) {
    const invalid = validateDocState(
      rawState([{ type: "paragraph", attrs: { nodeId: id(1), alignment: value }, content: [] }]),
    );
    assert.equal(invalid.ok, false);
    if (!invalid.ok) {
      assert.equal(invalid.error.reason, "invalid_attribute");
      assert.equal(invalid.error.pointer, "/doc/content/0/attrs/alignment");
    }
  }
});

test("image link validation accepts safe destinations and rejects unsafe or oversized ones", () => {
  const withLink = stateOf([image(id(1), { link: "https://example.test/docs?q=1" })]);
  const node = withLink.doc.content[0] as DocImageNode;
  assert.equal(node.attrs.link, "https://example.test/docs?q=1");

  const noLink = stateOf([image(id(1))]);
  assert.equal("link" in (noLink.doc.content[0]!.attrs as Record<string, unknown>), false, "null link is omitted");

  for (const raw of [
    "javascript:alert(1)",
    "data:text/html,x",
    "//evil.test/x",
    "https://exa mple.test",
    "a".repeat(2049),
  ]) {
    assert.equal(safeImageLink(raw), null, `refuses ${raw.slice(0, 30)}`);
    const invalid = validateDocState(rawState([image(id(1), { link: raw })]));
    assert.equal(invalid.ok, false);
    if (!invalid.ok) assert.equal(invalid.error.reason, "invalid_attribute");
  }
  assert.equal(safeImageLink("mailto:hola@example.test"), "mailto:hola@example.test");
  assert.equal(safeImageLink("https://example.test/x"), "https://example.test/x");
});

test("editor conversion and diff carry text alignment and image presentation attributes", () => {
  const before = stateOf([paragraph(id(1), "Texto"), image(id(2))]);
  const aligned = stateOf([
    paragraph(id(1), "Texto", "center"),
    image(id(2), {
      width: 480,
      alignment: "right",
      caption: "Nuevo pie",
      alt: "Nueva alt",
      link: "https://example.test",
    }),
  ]);
  const diff = diffDocStates(before, aligned, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : diff.reason);
  if (!diff.ok) return;
  assert.equal(
    diff.operations.some((op) => op.op === "set_attrs"),
    true,
    "attribute-only presentation changes produce set_attrs operations",
  );
  const applied = applyDocOperations(before, diff.operations, { tabId: "main" });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.error.reason);
  if (!applied.ok) return;
  const paragraphAfter = applied.value.state.doc.content[0] as DocParagraphNode;
  assert.equal(paragraphAfter.attrs.alignment, "center");
  const imageAfter = applied.value.state.doc.content[1] as DocImageNode;
  assert.equal(imageAfter.attrs.width, 480);
  assert.equal(imageAfter.attrs.alignment, "right");
  assert.equal(imageAfter.attrs.caption, "Nuevo pie");
  assert.equal(imageAfter.attrs.alt, "Nueva alt");
  assert.equal(imageAfter.attrs.link, "https://example.test");

  const editor = docStateToEditorJson(aligned);
  const converted = editorJsonToDocState(editor);
  assert.equal(converted.ok, true, converted.ok ? "" : converted.error.reason);
  if (converted.ok) {
    assert.equal((converted.value.doc.content[0]!.attrs as { alignment?: string }).alignment, "center");
    assert.equal((converted.value.doc.content[1] as DocImageNode).attrs.link, "https://example.test");
  }

  const cleared = stateOf([
    paragraph(id(1), "Texto"),
    image(id(2), { width: null, alignment: null, caption: null, alt: "", link: null }),
  ]);
  const removal = diffDocStates(aligned, cleared, { tabId: "main" });
  assert.equal(removal.ok, true, removal.ok ? "" : removal.reason);
  if (removal.ok) {
    const removed = applyDocOperations(aligned, removal.operations, { tabId: "main" });
    assert.equal(removed.ok, true, removed.ok ? "" : removed.error.reason);
    if (removed.ok) {
      assert.equal("alignment" in removed.value.state.doc.content[0]!.attrs, false);
      assert.equal("link" in (removed.value.state.doc.content[1]!.attrs as Record<string, unknown>), false);
    }
  }
});

test("domain actions insert, update, replace and align without mutating inputs", () => {
  const base = stateOf([paragraph(id(1), "Uno"), paragraph(id(2), "")]);
  const frozen = JSON.stringify(base);
  const inserted = insertImageBlockAfter(base, id(1), {
    sha256: SHA_A,
    alt: "Foto",
    caption: "Pie",
    link: "https://example.test",
  });
  assert.equal(inserted.ok, true, inserted.ok ? "" : inserted.reason);
  if (!inserted.ok) return;
  assert.equal(JSON.stringify(base), frozen, "input state is not mutated");
  assert.equal(inserted.value.doc.content.length, 3);
  const added = inserted.value.doc.content[1] as DocImageNode;
  assert.equal(added.type, "image");
  assert.equal(added.attrs.sha256, SHA_A);
  assert.equal(added.attrs.alt, "Foto");
  assert.equal(added.attrs.caption, "Pie");
  assert.equal(added.attrs.link, "https://example.test");
  assert.equal(added.attrs.nodeId, inserted.newNodeId);

  const replacedEmpty = insertImageBlockAfter(base, id(2), { sha256: SHA_B }, { replaceEmpty: true });
  assert.equal(replacedEmpty.ok, true);
  if (replacedEmpty.ok) assert.equal(replacedEmpty.value.doc.content.length, 2, "empty paragraph is replaced");

  const updated = updateImageBlock(inserted.value, added.attrs.nodeId, {
    alt: "Otra",
    caption: "",
    link: "javascript:alert(1)",
    width: 9000,
    alignment: "left",
  });
  assert.equal(updated.ok, false, "unsafe link and out-of-range width are refused atomically");
  assert.equal(JSON.stringify(inserted.value), JSON.stringify(inserted.value));

  const good = updateImageBlock(inserted.value, added.attrs.nodeId, {
    alt: "Otra",
    caption: "",
    link: "https://example.test/otra",
    width: 9000,
    alignment: "right",
  });
  assert.equal(good.ok, true, good.ok ? "" : good.reason);
  if (good.ok) {
    const next = findDocNode(good.value, added.attrs.nodeId) as DocImageNode;
    assert.equal(next.attrs.alt, "Otra");
    assert.equal(next.attrs.caption, null);
    assert.equal(next.attrs.link, "https://example.test/otra");
    assert.equal(next.attrs.width, 8192);
    assert.equal(next.attrs.alignment, "right");
  }

  const replaced = replaceImageBlockAsset(inserted.value, added.attrs.nodeId, SHA_B);
  assert.equal(replaced.ok, true, replaced.ok ? "" : replaced.reason);
  if (replaced.ok) {
    const next = findDocNode(replaced.value, added.attrs.nodeId) as DocImageNode;
    assert.equal(next.attrs.sha256, SHA_B);
    assert.equal(next.attrs.alt, "Foto");
    assert.equal(next.attrs.caption, "Pie");
    assert.equal(next.attrs.link, "https://example.test");
    assert.equal(next.attrs.alignment, null);
  }

  const aligned = setTextAlignment(inserted.value, [id(1)], "center");
  assert.equal(aligned.ok, true, aligned.ok ? "" : aligned.reason);
  if (aligned.ok) assert.equal((aligned.value.doc.content[0] as DocParagraphNode).attrs.alignment, "center");
  const left = setTextAlignment(inserted.value, [id(1)], "left");
  assert.equal(left.ok, true);
  if (left.ok) assert.equal("alignment" in left.value.doc.content[0]!.attrs, false);

  assert.equal(clampImageWidth(-10), 32);
  assert.equal(clampImageWidth(120.4), 120);
  assert.equal(clampImageWidth(99999), 8192);
});

test("safe insert source validation accepts safe URLs and raster data URLs only", () => {
  assert.equal(safeImageSourceUrl("https://example.test/image.png"), "https://example.test/image.png");
  assert.equal(safeImageSourceUrl("http://example.test/image.png"), "http://example.test/image.png");
  assert.equal(safeImageSourceUrl("data:image/png;base64,iVBORw0KGgo="), "data:image/png;base64,iVBORw0KGgo=");
  assert.equal(safeImageSourceUrl("data:text/html;base64,PHNjcmlwdD4="), null);
  assert.equal(safeImageSourceUrl("javascript:alert(1)"), null);
  assert.equal(safeImageSourceUrl("/artifact/id/asset/x"), null);
  assert.equal(safeImageSourceUrl("https://user:pass@example.test/x.png"), null);
});

test("rendering, reading model and rich exports preserve alignment and image links deterministically", () => {
  const doc = stateOf([
    paragraph(id(1), "Centrado", "center"),
    {
      type: "heading",
      attrs: { nodeId: id(2), level: 2, alignment: "right" },
      content: [{ type: "text", text: "Derecha" }],
    },
    image(id(3), { link: "https://example.test/photo", width: 320, alignment: "center" }),
  ]);
  const built = renderDocReading(doc, {
    mode: "screen",
    resolveImage: () => ({ kind: "authorized", src: "/artifact/a/asset/" + SHA_A }),
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  const html = built.value.html;
  assert.ok(html.includes('<p id="' + id(1) + '"'));
  assert.ok(html.includes('class="doc-align-center"'));
  assert.ok(html.includes('class="doc-align-right"'));
  const imageBlock = built.value.model.blocks[2];
  assert.ok(imageBlock !== undefined);
  assert.equal(imageBlock.kind, "image");
  if (imageBlock?.kind === "image") assert.equal(imageBlock.link, "https://example.test/photo");
  assert.ok(
    html.includes(
      '<a href="https://example.test/photo" target="_blank" rel="noopener noreferrer"><img src="/artifact/a/asset/' +
        SHA_A +
        '" alt="Portada" width="320"></a>',
    ),
  );
  const printHtml = renderDocReadingHtml(built.value.model, {
    mode: "print",
    resolveImage: () => ({ kind: "authorized", src: "data:image/png;base64,iVBORw0KGgo=" }),
  });
  assert.ok(printHtml.includes('width="320"'));
  assert.ok(printHtml.includes('href="https://example.test/photo"'));
  const lossy = projectMarkdown(doc);
  assert.ok(lossy.losses.some((loss) => loss.kind === "text_alignment"));
  assert.ok(lossy.losses.some((loss) => loss.kind === "image_link"));
});

test("anchor map remains valid and diff operations use existing anchors with alignment changes", () => {
  const before = stateOf([paragraph(id(1), "Ancla")]);
  const after = setTextAlignment(before, [id(1)], "center");
  assert.equal(after.ok, true);
  if (!after.ok) return;
  const diff = diffDocStates(before, after.value, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : diff.reason);
  if (!diff.ok) return;
  const anchor = {
    id: "a1",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "node" as const, nodeId: id(1) },
  };
  const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors: [anchor] });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.error.reason);
  if (applied.ok) {
    assert.deepEqual(applied.value.anchors, [anchor], "alignment-only edits keep anchors recovered");
    assert.equal(buildAnchorMap(applied.value.anchors)[id(1)]?.[0], "a1");
  }
});

test("block helper returns nested image inside containers", () => {
  const state = stateOf([
    {
      type: "blockquote",
      attrs: { nodeId: id(10) },
      content: [image(id(11))],
    },
  ]);
  const found = findDocNode(state, id(11)) as DocBlockNode | null;
  assert.equal(found?.type, "image");
  assert.equal(findDocNode(state, id(99)), null);
});
