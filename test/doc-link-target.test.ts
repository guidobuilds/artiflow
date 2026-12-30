import assert from "node:assert/strict";
import { test } from "node:test";

import { getSchema, Mark, Node, type AnyConfig } from "@tiptap/core";
import { type Mark as ProseMirrorMark, Schema, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { CellSelection, tableNodes } from "@tiptap/pm/tables";

import { docEditorExtensions } from "../apps/dashboard/src/doc/doc-extensions.ts";
import { resolveDocLinkTarget } from "../apps/dashboard/src/doc/doc-link-target.ts";

const schema = getSchema(docEditorExtensions({ undo: () => {}, redo: () => {}, link: () => {} }));

const linkMark = (href: string) => schema.marks.link!.create({ href, title: null });
const boldMark = () => schema.marks.bold!.create();
const italicMark = () => schema.marks.italic!.create();
const text = (content: string, ...marks: ProseMirrorMark[]) => schema.text(content, marks);
const paragraph = (nodeId: string, ...children: ProseMirrorNode[]) =>
  schema.nodes.paragraph!.create({ nodeId }, children);
const docOf = (...blocks: ProseMirrorNode[]) => schema.nodes.doc!.create(null, blocks);
const targetAt = (doc: ProseMirrorNode, from: number, to = from) => ({
  doc,
  selection: TextSelection.create(doc, from, to),
});

test("a collapsed caret inside a link or touching either edge edits the whole contiguous link", () => {
  const doc = docOf(
    paragraph(
      "p1",
      text("Go "),
      text("link", linkMark("https://example.com/a"), boldMark()),
      text("ed", linkMark("https://example.com/a"), italicMark()),
      text(" now"),
    ),
  );
  assert.deepEqual(targetAt(doc, 9).selection.from, 9);
  assert.deepEqual(resolveDocLinkTarget(targetAt(doc, 9)), {
    from: 4,
    to: 10,
    mode: "edit",
    href: "https://example.com/a",
  });
  assert.deepEqual(resolveDocLinkTarget(targetAt(doc, 4)), {
    from: 4,
    to: 10,
    mode: "edit",
    href: "https://example.com/a",
  });
  assert.deepEqual(resolveDocLinkTarget(targetAt(doc, 10)), {
    from: 4,
    to: 10,
    mode: "edit",
    href: "https://example.com/a",
  });
  assert.equal(resolveDocLinkTarget(targetAt(doc, 2)), null);
  assert.equal(resolveDocLinkTarget(targetAt(doc, 11)), null);
});

test("a selection wholly inside one link expands to the whole contiguous link across formatting", () => {
  const doc = docOf(
    paragraph(
      "p1",
      text("Go "),
      text("link", linkMark("https://example.com/a"), boldMark()),
      text("ed", linkMark("https://example.com/a"), italicMark()),
      text(" now"),
    ),
  );
  assert.deepEqual(resolveDocLinkTarget(targetAt(doc, 5, 7)), {
    from: 4,
    to: 10,
    mode: "edit",
    href: "https://example.com/a",
  });
  assert.deepEqual(resolveDocLinkTarget(targetAt(doc, 8, 9)), {
    from: 4,
    to: 10,
    mode: "edit",
    href: "https://example.com/a",
  });
});

test("a selection touching two links is multiple with exact selection bounds", () => {
  const differentHrefs = docOf(
    paragraph(
      "p1",
      text("one "),
      text("alpha", linkMark("https://example.com/a")),
      text(" mid "),
      text("beta", linkMark("https://example.com/b")),
      text(" end"),
    ),
  );
  assert.deepEqual(resolveDocLinkTarget(targetAt(differentHrefs, 7, 17)), {
    from: 7,
    to: 17,
    mode: "multiple",
    href: "",
  });
  const adjacent = docOf(
    paragraph("p1", text("alpha", linkMark("https://example.com/a")), text("beta", linkMark("https://example.com/b"))),
  );
  assert.deepEqual(resolveDocLinkTarget(targetAt(adjacent, 2, 8)), {
    from: 2,
    to: 8,
    mode: "multiple",
    href: "",
  });
  const separated = docOf(
    paragraph(
      "p1",
      text("alpha", linkMark("https://example.com/a")),
      text(" mid "),
      text("beta", linkMark("https://example.com/a")),
    ),
  );
  assert.deepEqual(resolveDocLinkTarget(targetAt(separated, 2, 13)), {
    from: 2,
    to: 13,
    mode: "multiple",
    href: "",
  });
});

test("a selection spanning links in different textblocks is multiple", () => {
  const doc = docOf(
    paragraph("p1", text("one", linkMark("https://example.com/a"))),
    paragraph("p2", text("two", linkMark("https://example.com/a"))),
  );
  assert.deepEqual(resolveDocLinkTarget(targetAt(doc, 2, 8)), {
    from: 2,
    to: 8,
    mode: "multiple",
    href: "",
  });
});

test("one link plus unlinked text edits with the link href and the exact selection", () => {
  const doc = docOf(paragraph("p1", text("Go "), text("alpha", linkMark("https://example.com/a")), text(" now")));
  assert.deepEqual(resolveDocLinkTarget(targetAt(doc, 2, 7)), {
    from: 2,
    to: 7,
    mode: "edit",
    href: "https://example.com/a",
  });
  assert.deepEqual(resolveDocLinkTarget(targetAt(doc, 5, 11)), {
    from: 5,
    to: 11,
    mode: "edit",
    href: "https://example.com/a",
  });
});

test("a selection without links creates a link over the exact selection", () => {
  const doc = docOf(paragraph("p1", text("plain text")));
  assert.deepEqual(resolveDocLinkTarget(targetAt(doc, 2, 6)), {
    from: 2,
    to: 6,
    mode: "create",
    href: "",
  });
});

test("selections that cannot hold a link mark resolve to null", () => {
  const code = docOf(schema.nodes.codeBlock!.create({ nodeId: "c1", language: null }, [schema.text("code here")]));
  assert.equal(resolveDocLinkTarget(targetAt(code, 1, 4)), null);
  assert.equal(resolveDocLinkTarget(targetAt(code, 3)), null);
  const image = docOf(schema.nodes.image!.create({ nodeId: "i1" }));
  assert.equal(resolveDocLinkTarget({ doc: image, selection: NodeSelection.create(image, 0) }), null);
  const withParagraph = docOf(paragraph("p1", text("Text")));
  assert.equal(
    resolveDocLinkTarget({
      doc: withParagraph,
      selection: NodeSelection.create(withParagraph, 0),
    }),
    null,
  );
  const tableSchema = new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: { content: "inline*", group: "block" },
      text: { group: "inline" },
      ...tableNodes({ tableGroup: "block", cellContent: "paragraph+", cellAttributes: {} }),
    },
    marks: {
      link: {
        attrs: { href: { default: null }, title: { default: null } },
        inclusive: false,
      },
    },
  });
  const cell = (value: string) =>
    tableSchema.node("table_cell", null, [tableSchema.node("paragraph", null, [tableSchema.text(value)])]);
  const table = tableSchema.node("doc", null, [
    tableSchema.node("table", null, [tableSchema.node("table_row", null, [cell("A"), cell("B")])]),
  ]);
  let cellPos = 0;
  table.descendants((node, pos) => {
    if (node.type.name === "table_cell" && cellPos === 0) cellPos = pos;
    return true;
  });
  const cellSelection = CellSelection.create(table, cellPos);
  assert.equal(resolveDocLinkTarget({ doc: table, selection: cellSelection }), null);
});

test("text excluded from the link mark resolves to null", () => {
  const Sealed = Mark.create({ name: "sealed", excludes: "link" });
  const Link = Mark.create({
    name: "link",
    addAttributes() {
      return { href: { default: null }, title: { default: null } };
    },
  });
  const Doc = Node.create({ name: "doc", topNode: true, content: "block+" });
  const TextNode = Node.create({ name: "text", group: "inline" });
  const Paragraph = Node.create({ name: "paragraph", group: "block", content: "inline*" });
  const sealedSchema = getSchema([Doc, TextNode, Paragraph, Sealed, Link] satisfies AnyConfig[]);
  const sealedDoc = sealedSchema.node("doc", null, [
    sealedSchema.node("paragraph", null, [sealedSchema.text("sealed", [sealedSchema.marks.sealed!.create()])]),
  ]);
  assert.equal(
    resolveDocLinkTarget({
      doc: sealedDoc,
      selection: TextSelection.create(sealedDoc, 2, 5),
    }),
    null,
  );
});
