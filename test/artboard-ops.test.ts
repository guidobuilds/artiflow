import assert from "node:assert/strict";
import test from "node:test";

import {
  ARTBOARD_OP_CONTENT_MAX_BYTES,
  ARTBOARD_OP_MAX_OPS,
  applyArtboardOps,
  artboardOpsFailureOf,
  type ArtboardOp,
} from "../packages/domain/src/scene/artboard-ops.ts";
import { artboardDigestOf, parseArtboardDocument } from "../packages/domain/src/scene/artboard-serialize.ts";
import { interiorInsertMarkupOf } from "../packages/domain/src/bridge/interior-insert.ts";

const html = [
  "<!doctype html>",
  "<html><head><title>Page</title></head>",
  '<body><main><section class="card"><h2>Hello</h2><p class="lead">Text</p></section><button>Buy</button></main></body></html>',
].join("\n");

const section = "0/1/0/0";
const heading = "0/1/0/0/0";
const paragraph = "0/1/0/0/1";
const button = "0/1/0/1";

const apply = (ops: ArtboardOp[], source = html) => applyArtboardOps(source, ops);

const reasonOf = (ops: unknown): string | null => artboardOpsFailureOf(ops)?.reason ?? null;

test("paths in the fixture resolve to the expected elements", () => {
  const document = parseArtboardDocument(html);
  assert.equal(document.byPath.get(heading)?.tag, "h2");
  assert.equal(document.byPath.get(paragraph)?.attributes[0]?.value, "lead");
  assert.equal(document.byPath.get(button)?.tag, "button");
  assert.equal(document.byPath.get(section)?.path, section);
});

test("a style patch changes only the named declarations of one node", () => {
  const write = apply([
    {
      kind: "patch",
      nodeId: paragraph,
      ops: [
        { kind: "inline-style", name: "color", value: "#ff0000" },
        { kind: "inline-style", name: "font-size", value: "18px" },
      ],
    },
  ]);
  assert.equal(write.rejection, null);
  assert.equal(write.applied, 1);
  assert.match(write.html, /<p class="lead" style="color: #ff0000; font-size: 18px">Text<\/p>/);
  assert.equal(write.digest, artboardDigestOf(write.html));
  assert.ok(write.bytes > 0);
  assert.doesNotMatch(write.html, /<h2 style=/);
});

test("a style patch removes a declaration with a null value", () => {
  const start = html.replace('<p class="lead">', '<p class="lead" style="color: #ff0000; opacity: 1;">');
  const write = apply(
    [
      {
        kind: "patch",
        nodeId: paragraph,
        ops: [
          { kind: "inline-style", name: "color", value: null },
          { kind: "inline-style", name: "opacity", value: "0.5" },
        ],
      },
    ],
    start,
  );
  assert.equal(write.rejection, null);
  assert.match(write.html, /<p class="lead" style="\s*opacity: 0\.5;?"/);
});

test("a text patch replaces the content of the node and escapes markup", () => {
  const write = apply([{ kind: "patch", nodeId: heading, ops: [{ kind: "text", value: "a < b & c" }] }]);
  assert.equal(write.rejection, null);
  assert.match(write.html, /<h2>a &lt; b &amp; c<\/h2>/);
});

test("a content operation replaces the inner HTML the text editor produced", () => {
  const write = apply([{ kind: "content", nodeId: paragraph, html: '<strong>Hello</strong> <a href="#">there</a>' }]);
  assert.equal(write.rejection, null);
  assert.match(write.html, /<p class="lead"><strong>Hello<\/strong> <a href="#">there<\/a><\/p>/);
});

test("content operations accept the markup the document already holds", () => {
  for (const inner of [
    'Hello <strong class="brand">world</strong>',
    '<span id="lead" data-role="x">text</span>',
    '<img src="/a.png" alt="">caption',
    '<a href="#section">go</a>',
    '<p style="color: red">x</p><ul><li>a</li><li>b</li></ul>',
    "<br>",
  ]) {
    const write = apply([{ kind: "content", nodeId: paragraph, html: inner }]);
    assert.equal(write.rejection, null, inner);
    assert.ok(write.html.includes(inner), inner);
  }
});

test("content operations refuse active markup and an unbalanced payload", () => {
  for (const inner of [
    "<script>alert(1)</script>",
    '<span onclick="alert(1)">x</span>',
    '<a href="javascript:alert(1)">x</a>',
    '<a href="data:text/html,x">x</a>',
    '<span style="background:url(http://example.test/x)">x</span>',
    "<iframe srcdoc=x></iframe>",
    "<style>p{color:red}</style>",
  ]) {
    const write = apply([{ kind: "content", nodeId: paragraph, html: inner }]);
    assert.equal(write.rejection?.reason, "forbidden-markup", inner);
    assert.equal(write.html, html, inner);
  }
  for (const inner of ["<strong>cut", "<!-- comment -->"]) {
    const unbalanced = apply([{ kind: "content", nodeId: paragraph, html: inner }]);
    assert.equal(unbalanced.rejection?.reason, "invalid-html", inner);
    assert.equal(unbalanced.html, html, inner);
  }
});

test("a batch refuses a path-addressed operation after a structural one", () => {
  const write = apply([
    { kind: "remove", nodeId: heading },
    { kind: "patch", nodeId: paragraph, ops: [{ kind: "inline-style", name: "color", value: "#123456" }] },
  ]);
  assert.equal(write.rejection?.reason, "structural-order");
  assert.equal(write.rejection?.index, 1);
  assert.equal(write.html, html, "the batch is refused whole");
  const structuralLast = apply([
    { kind: "patch", nodeId: paragraph, ops: [{ kind: "inline-style", name: "color", value: "#123456" }] },
    { kind: "remove", nodeId: heading },
  ]);
  assert.equal(structuralLast.rejection, null, "a structural operation may close the batch");
});

test("content operations refuse a payload over the byte budget", () => {
  const inner = "x".repeat(ARTBOARD_OP_CONTENT_MAX_BYTES + 1);
  const write = apply([{ kind: "content", nodeId: paragraph, html: inner }]);
  assert.equal(write.rejection?.reason, "too-large");
  assert.equal(write.html, html);
});

test("a tag operation renames the element and keeps its attributes and content", () => {
  const write = apply([{ kind: "tag", nodeId: paragraph, tag: "h3" }]);
  assert.equal(write.rejection, null);
  assert.match(write.html, /<h3 class="lead">Text<\/h3>/);
  assert.doesNotMatch(write.html, /<p class="lead">/);
});

test("a tag operation refuses a tag outside what the text editor offers", () => {
  const write = apply([{ kind: "tag", nodeId: paragraph, tag: "script" }]);
  assert.equal(write.rejection?.reason, "invalid-value");
  assert.equal(write.html, html);
});

test("insert adds the shared piece markup before, after or into a node", () => {
  const before = apply([{ kind: "insert", anchorId: button, position: "before", piece: "text" }]);
  assert.equal(before.rejection, null);
  assert.ok(before.html.includes(`${interiorInsertMarkupOf("text")}<button>Buy</button>`));

  const after = apply([{ kind: "insert", anchorId: heading, position: "after", piece: "rect" }]);
  assert.ok(after.html.includes(`<h2>Hello</h2>${interiorInsertMarkupOf("rect")}<p class="lead">`));

  const into = apply([{ kind: "insert", anchorId: section, position: "into", piece: "text" }]);
  assert.ok(into.html.includes(`Text</p>${interiorInsertMarkupOf("text")}</section>`));
});

test("an insert of a wrapping piece wraps the anchor in the shared container", () => {
  const write = apply([{ kind: "insert", anchorId: paragraph, position: "after", piece: "stack" }]);
  assert.equal(write.rejection, null);
  assert.ok(
    write.html.includes(`<div style="display: flex; flex-direction: column; gap: 8px;"><p class="lead">Text</p></div>`),
  );
});

test("duplicate clones exactly the named node and never its ancestor", () => {
  const headingClone = apply([{ kind: "duplicate", nodeId: heading }]);
  assert.equal(headingClone.rejection, null);
  assert.equal(headingClone.html.split("<main").length - 1, 1, "the main stays a single one");
  assert.equal(headingClone.html.split("<h2").length - 1, 2, "the heading is the node that was cloned");
  const mainClone = apply([{ kind: "duplicate", nodeId: section.replace("/0/0", "/0") }]);
  assert.equal(mainClone.rejection, null, "duplicating a container is allowed and clones that container");
  assert.equal(mainClone.html.split("<main").length - 1, 2);
});

test("node paths count elements only, so text and comments do not shift identity", () => {
  const mixed = "<html><body>text<!-- note --><div>a</div>tail<span>b</span></body></html>";
  const parsed = parseArtboardDocument(mixed);
  assert.deepEqual(
    [...parsed.byPath.entries()].map(([path, element]) => `${path}:${element.tag}`),
    ["0:html", "0/0:body", "0/0/0:div", "0/0/1:span"],
  );
  const write = apply([{ kind: "duplicate", nodeId: "0/0/0" }], mixed);
  assert.equal(write.rejection, null);
  assert.equal(write.html.split("<div>").length - 1, 2);
  assert.equal(write.html.split("<span>").length - 1, 1, "the sibling is untouched");
});

test("duplicate clones the subtree right after the node", () => {
  const write = apply([{ kind: "duplicate", nodeId: paragraph }]);
  assert.equal(write.rejection, null);
  assert.equal(write.html.match(/<p class="lead">Text<\/p>/g)?.length, 2);
  assert.ok(write.html.includes('<p class="lead">Text</p><p class="lead">Text</p>'));
});

test("remove deletes the node and its subtree", () => {
  const write = apply([{ kind: "remove", nodeId: heading }]);
  assert.equal(write.rejection, null);
  assert.doesNotMatch(write.html, /<h2>Hello<\/h2>/);
});

test("structure operations refuse the document element and its direct children", () => {
  assert.equal(apply([{ kind: "remove", nodeId: "0/1" }]).rejection?.reason, "guarded");
  assert.equal(apply([{ kind: "duplicate", nodeId: "0/0" }]).rejection?.reason, "guarded");
  assert.equal(apply([{ kind: "remove", nodeId: "0" }]).rejection?.reason, "guarded");
});

test("move places the node at the index of the target parent", () => {
  const write = apply([{ kind: "move", nodeId: heading, parentId: section, index: 1 }]);
  assert.equal(write.rejection, null);
  assert.ok(write.html.includes(`<p class="lead">Text</p><h2>Hello</h2>`));
});

test("move refuses a cycle, an invalid index and a guarded parent", () => {
  assert.equal(apply([{ kind: "move", nodeId: section, parentId: heading, index: 0 }]).rejection?.reason, "cycle");
  assert.equal(
    apply([{ kind: "move", nodeId: heading, parentId: section, index: 5 }]).rejection?.reason,
    "invalid-index",
  );
  const guarded = html.replace("<section", "<select><section").replace("</section>", "</section></select>");
  const write = apply([{ kind: "move", nodeId: "0/1/0/0/0/1", parentId: "0/1/0/0", index: 0 }], guarded);
  assert.equal(write.rejection?.reason, "guarded");
});

test("a missing node rejects the whole request and leaves the source byte-identical", () => {
  const write = apply([
    { kind: "patch", nodeId: heading, ops: [{ kind: "text", value: "Changed" }] },
    { kind: "remove", nodeId: "0/9/9" },
  ]);
  assert.equal(write.rejection?.index, 1);
  assert.equal(write.rejection?.reason, "missing-node");
  assert.equal(write.html, html);
  assert.equal(write.applied, 0);
});

test("structural validation rejects malformed requests before touching the document", () => {
  assert.equal(reasonOf([]), "unknown-op");
  assert.equal(reasonOf([{ kind: "explode", nodeId: heading }]), "unknown-op");
  assert.equal(reasonOf([{ kind: "remove", nodeId: "nope" }]), "invalid-node");
  assert.equal(
    reasonOf([
      { kind: "remove", nodeId: heading },
      { kind: "tag", nodeId: heading, tag: "x" },
    ]),
    "invalid-value",
  );
  assert.equal(reasonOf([{ kind: "move", nodeId: heading, parentId: section, index: -1 }]), "invalid-index");
  const tooMany = Array.from({ length: ARTBOARD_OP_MAX_OPS + 1 }, () => ({ kind: "remove", nodeId: heading }));
  assert.equal(reasonOf(tooMany), "too-large");
});

test("the byte limit is enforced on the result of all the operations", () => {
  const write = applyArtboardOps(html, [{ kind: "duplicate", nodeId: paragraph }], { maxBytes: 10 });
  assert.equal(write.rejection?.reason, "too-large");
  assert.equal(write.html, html);
});

test("several operations apply in order against the document each step produced", () => {
  const write = apply([
    { kind: "patch", nodeId: paragraph, ops: [{ kind: "inline-style", name: "color", value: "#123456" }] },
    { kind: "insert", anchorId: paragraph, position: "after", piece: "text" },
  ]);
  assert.equal(write.rejection, null);
  assert.equal(write.applied, 2);
  assert.ok(write.html.includes(`<p class="lead" style="color: #123456">Text</p>${interiorInsertMarkupOf("text")}`));
});
