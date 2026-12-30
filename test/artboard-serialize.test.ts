import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { interiorBridgeBody } from "../packages/domain/src/bridge/interior-bridge.ts";
import { createFakeFrame, runBridge } from "./helpers/interior-dom.ts";
import { INTERIOR_CHANNEL, INTERIOR_VERSION } from "../packages/domain/src/html/interior-protocol.ts";
import { sha256HexOfUtf8 } from "../packages/domain/src/sha256.ts";
import {
  applyStyleDeclarations,
  artboardAttributeOf,
  artboardDigestOf,
  artboardElementAt,
  artboardIdentityOf,
  decodeArtboardText,
  escapeArtboardAttribute,
  parseArtboardDocument,
  serializeArtboardLive,
  splitStyleDeclarations,
} from "../packages/domain/src/scene/artboard-serialize.ts";

const FIXTURES = new URL("./fixtures/artboard/", import.meta.url);

test("artboard digests use the shared browser-safe sha256 for valid and ill-formed text", () => {
  const samples = ["", "<p>Hello</p>", "café 😀", "lone high \uD800 and low \uDC00", "pair \uD83D\uDE00"];
  for (const sample of samples) {
    assert.equal(artboardDigestOf(sample), sha256HexOfUtf8(sample));
  }
});

const fixtureNames = (): string[] =>
  readdirSync(FIXTURES)
    .filter((name) => name.endsWith(".html"))
    .sort();

const fixture = (name: string): string => readFileSync(new URL(name, FIXTURES), "utf8");

const changedSpan = (before: string, after: string): { start: number; end: number; removed: string; added: string } => {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  let tail = 0;
  while (
    tail < before.length - start &&
    tail < after.length - start &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail += 1;
  }
  return {
    start,
    end: before.length - tail,
    removed: before.slice(start, before.length - tail),
    added: after.slice(start, after.length - tail),
  };
};

test("every fixture survives a read and rewrite with no edit, byte for byte", () => {
  const names = fixtureNames();
  assert.ok(names.length >= 7, "the matrix covers every serialization hazard");
  for (const name of names) {
    const source = fixture(name);
    const write = serializeArtboardLive(source, []);
    assert.equal(write.html, source, `${name} round-trips byte-identical`);
    assert.equal(write.bytes, Buffer.byteLength(source, "utf8"), `${name} byte count is the source size`);
    assert.deepEqual(write.changes, [], `${name} reports no change`);
    assert.deepEqual(write.rejected, [], `${name} rejects nothing`);
  }
});

test("the matrix covers quotes, entities, svg, script, whitespace, comments and cdata", () => {
  const names = fixtureNames();
  for (const required of [
    "quotes.html",
    "entities.html",
    "svg.html",
    "script.html",
    "whitespace.html",
    "comments.html",
    "mixed.html",
  ]) {
    assert.ok(names.includes(required), `${required} is part of the matrix`);
  }
  const mixed = parseArtboardDocument(fixture("mixed.html"));
  assert.deepEqual(
    mixed.elements.map((element) => element.tag),
    [
      "html",
      "head",
      "meta",
      "title",
      "style",
      "body",
      "main",
      "section",
      "h1",
      "p",
      "strong",
      "pre",
      "figure",
      "svg",
      "figcaption",
      "script",
    ],
  );
  assert.equal(artboardElementAt(mixed, "0/1/0/0")?.tag, "section");
  assert.equal(artboardElementAt(mixed, "0/1/0")?.tag, "main");
  assert.equal(artboardElementAt(mixed, "0/9"), null);
  assert.equal(artboardElementAt(mixed, "nope"), null);
});

test("scripts, styles, comments and cdata keep their raw content untouched", () => {
  const script = parseArtboardDocument(fixture("script.html"));
  const code = artboardElementAt(script, "1");
  assert.equal(code?.tag, "script");
  assert.equal(code?.rawText, true);
  assert.match(code?.children[0]?.kind === "text" ? code.children[0].raw : "", /a<b && c>d/);
  assert.equal(code?.rawText, true);
  const style = artboardElementAt(script, "2");
  assert.equal(
    style?.children[0]?.kind === "text" ? style.children[0].raw.trim() : "",
    '.card > p::after { content: "</not-a-tag>"; }',
  );
  const comments = parseArtboardDocument(fixture("comments.html"));
  const kinds = comments.items.map((item) => (item.kind === "markup" ? item.name : item.kind));
  assert.deepEqual(kinds, ["comment", "text", "element", "text", "comment", "text"]);
});

test("raw text closing tags keep their source offsets after Unicode case expansion", () => {
  const raw = 'const text = "İ </div>";';
  const closingTag = "</SCRIPT>";
  const source = `<p>İ</p><script>${raw}${closingTag}<p>next</p>`;
  const document = parseArtboardDocument(source);
  const script = artboardElementAt(document, "1");
  assert.equal(script?.children[0]?.kind === "text" ? script.children[0].raw : null, raw);
  assert.equal(script?.closeStart, source.indexOf(closingTag));
  assert.equal(script?.closeEnd, source.indexOf(closingTag) + closingTag.length);
  assert.equal(artboardElementAt(document, "2")?.tag, "p");
});

test("an inline padding edit changes only the target style attribute", () => {
  const source = fixture("edit.html");
  const document = parseArtboardDocument(source);
  const card = artboardElementAt(document, "0/0/0/0");
  assert.equal(card?.tag, "div");
  assert.equal(artboardAttributeOf(card, "id")?.value, "card");
  const write = serializeArtboardLive(source, [{ kind: "style", path: "0/0/0/0", declarations: { padding: "24px" } }]);
  assert.deepEqual(write.rejected, []);
  assert.equal(write.changes.length, 1);
  const change = write.changes[0];
  assert.equal(change?.attribute, "style");
  assert.equal(change?.from, "padding: 8px; color: #111");
  assert.equal(change?.to, "padding: 24px; color: #111");
  const span = changedSpan(source, write.html);
  assert.ok(span.start >= (card?.openStart ?? 0), "the change starts inside the card open tag");
  assert.ok(span.end <= (card?.openEnd ?? 0), "the change ends inside the card open tag");
  assert.equal(span.removed, "8");
  assert.equal(span.added, "24");
  assert.equal(write.html.includes("<p>Texto &amp; m&aacute;s</p>"), true, "the rest of the document is untouched");
  assert.equal(write.html.includes('style="padding: 2px"'), true, "sibling styles are untouched");
});

test("a style edit on an element without a style attribute inserts one and nothing else moves", () => {
  const source = fixture("edit.html");
  const write = serializeArtboardLive(source, [{ kind: "style", path: "0/0/0/0/0", declarations: { margin: "0" } }]);
  assert.equal(write.changes.length, 1);
  assert.equal(write.changes[0]?.from, null);
  const span = changedSpan(source, write.html);
  assert.equal(span.removed, "");
  assert.equal(span.added, ' style="margin: 0"');
  assert.equal(write.html.includes('<p style="margin: 0">Texto'), true);
});

test("removing the only inline declaration removes the style attribute", () => {
  const source = "<div><p>Hi</p></div>";
  const added = serializeArtboardLive(source, [{ kind: "style", path: "0/0", declarations: { color: "red" } }]);
  assert.equal(added.html, '<div><p style="color: red">Hi</p></div>');
  const removed = serializeArtboardLive(added.html, [{ kind: "style", path: "0/0", declarations: { color: null } }]);
  assert.equal(removed.html, source);
  assert.equal(applyStyleDeclarations("color: red", { color: null }), "");
  assert.equal(applyStyleDeclarations("color: red; ", { color: null }), "");
});

test("the same style edit twice is idempotent", () => {
  const source = fixture("edit.html");
  const once = serializeArtboardLive(source, [{ kind: "style", path: "0/0/0/0", declarations: { padding: "24px" } }]);
  const twice = serializeArtboardLive(once.html, [
    { kind: "style", path: "0/0/0/0", declarations: { padding: "24px" } },
  ]);
  assert.equal(twice.html, once.html);
  assert.deepEqual(twice.changes, []);
});

test("attribute writes preserve every other byte of the document", () => {
  const source = fixture("edit.html");
  const write = serializeArtboardLive(source, [
    { kind: "attribute", path: "0/0/0/1", name: "class", value: "otro" },
    { kind: "attribute", path: "0/0/0/1", name: "data-x", value: 'a "b" & <c>' },
  ]);
  assert.deepEqual(write.rejected, []);
  assert.equal(
    write.html.includes('<div id="other" style="padding: 2px" class="otro" data-x="a &quot;b&quot; &amp; &lt;c&gt;">'),
    true,
  );
  assert.deepEqual(
    write.changes.map((change) => change.attribute),
    ["class", "data-x"],
  );
});

test("removing an attribute leaves no empty gap behind", () => {
  const source = fixture("edit.html");
  const write = serializeArtboardLive(source, [{ kind: "attribute", path: "0/0/0/1", name: "id", value: null }]);
  assert.deepEqual(write.rejected, []);
  assert.equal(write.html.includes('<div style="padding: 2px">'), true);
  assert.equal(write.changes.length, 1);
  assert.equal(write.changes[0]?.to, null);
  const document = parseArtboardDocument(write.html);
  assert.equal(document.elements.length, 6, "the removed id attribute does not create or destroy elements");
  assert.equal(artboardAttributeOf(artboardElementAt(document, "0/0/0/1") as never, "id"), null);
});

test("edits that target missing nodes or oversized values are rejected, never guessed", () => {
  const source = fixture("edit.html");
  const write = serializeArtboardLive(source, [
    { kind: "style", path: "0/9/9", declarations: { padding: "1px" } },
    { kind: "attribute", path: "0/0", name: "data-blob", value: "x".repeat(9000) },
  ]);
  assert.equal(write.html, source);
  assert.deepEqual(write.changes, []);
  assert.deepEqual(write.rejected, [
    { path: "0/9/9", name: "style", reason: "missing-node" },
    { path: "0/0", name: "data-blob", reason: "too-long" },
  ]);
});

test("an attribute name that could break out of the tag is rejected, never written", () => {
  const source = fixture("edit.html");
  const write = serializeArtboardLive(source, [
    { kind: "attribute", path: "0/0", name: 'title" onload="alert(1)', value: "x" },
    { kind: "attribute", path: "0/0", name: "data-ok", value: "kept" },
  ]);
  assert.equal(write.html.includes("onload"), false, "a crafted name never reaches the markup");
  assert.deepEqual(
    write.rejected.map((rejection) => [rejection.name, rejection.reason]),
    [['title" onload="alert(1)', "invalid-name"]],
  );
  assert.deepEqual(
    write.changes.map((change) => change.attribute),
    ["data-ok"],
  );
});

test("node identity survives reformatting but not a style change", () => {
  const source = fixture("edit.html");
  const reformatted = source.replace(
    '<div id="card" style="padding: 8px; color: #111">',
    "<div   id='card'\n    style=\"padding: 8px;   color: #111\"   >",
  );
  assert.notEqual(reformatted, source);
  const before = artboardIdentityOf(parseArtboardDocument(source));
  const after = artboardIdentityOf(parseArtboardDocument(reformatted));
  assert.equal(before["0/0/0/0"], after["0/0/0/0"]);
  assert.equal(before["0"], after["0"]);
  const edited = artboardIdentityOf(
    parseArtboardDocument(
      serializeArtboardLive(source, [{ kind: "style", path: "0/0/0/0", declarations: { padding: "24px" } }]).html,
    ),
  );
  assert.notEqual(before["0/0/0/0"], edited["0/0/0/0"]);
  assert.notEqual(before["0/0/0"], edited["0/0/0"]);
  assert.notEqual(before["0"], edited["0"]);
  assert.equal(before["0/0/0/0/0"], edited["0/0/0/0/0"], "the paragraph below the edit keeps its identity");
  assert.equal(before["0/0/0/1"], edited["0/0/0/1"], "the sibling keeps its identity");
});

test("entity spelling and attribute order do not move an identity", () => {
  const left = parseArtboardDocument('<div class="a"><p title="x &amp; y">a &amp; b</p></div>');
  const right = parseArtboardDocument('<div class="a"><p title="x &#38; y">a &#x26; b</p></div>');
  assert.equal(artboardIdentityOf(left)["0/0"], artboardIdentityOf(right)["0/0"]);
  const reordered = parseArtboardDocument('<div data-b="2" data-a="1"><p>t</p></div>');
  const ordered = parseArtboardDocument('<div data-a="1" data-b="2"><p>t</p></div>');
  assert.equal(artboardIdentityOf(reordered)["0"], artboardIdentityOf(ordered)["0"]);
});

test("two nodes with identical content share a digest while keeping distinct paths", () => {
  const document = parseArtboardDocument("<div><p>igual</p><p>igual</p></div>");
  const identity = artboardIdentityOf(document);
  assert.equal(identity["0/0"], identity["0/1"]);
  assert.notEqual(identity["0/0"], identity["0"]);
});

test("the identity digest is injectable so callers can keep a deterministic scheme", () => {
  const source = fixture("edit.html");
  const write = serializeArtboardLive(source, [], { digest: (text) => `${text.length}` });
  const document = parseArtboardDocument(source);
  assert.equal(Object.keys(write.identity).length, document.elements.length);
  assert.equal(write.digest, String(source.length));
  assert.equal(artboardIdentityOf(document)["0"], serializeArtboardLive(source, []).identity["0"]);
});

test("style declarations are split without breaking quoted or parenthesised semicolons", () => {
  assert.deepEqual(splitStyleDeclarations("a: 1; b: 2"), ["a: 1", " b: 2"]);
  assert.deepEqual(splitStyleDeclarations("background-image: url(data:image/png;base64,AAA); color: red"), [
    "background-image: url(data:image/png;base64,AAA)",
    " color: red",
  ]);
  assert.deepEqual(splitStyleDeclarations('content: "a;b"'), ['content: "a;b"']);
});

test("style declaration edits keep untouched declarations exactly as written", () => {
  assert.equal(applyStyleDeclarations("color: red; padding: 8px", { padding: "8px" }), "color: red; padding: 8px");
  assert.equal(applyStyleDeclarations("color:red;padding:8px", { padding: "12px" }), "color:red;padding:12px");
  assert.equal(applyStyleDeclarations("color: red", { padding: "8px" }), "color: red; padding: 8px");
  assert.equal(applyStyleDeclarations("", { padding: "8px" }), "padding: 8px");
  assert.equal(applyStyleDeclarations("color: red; padding: 8px", { padding: null }), "color: red");
  assert.equal(applyStyleDeclarations("padding: 8px;", { padding: "9px" }), "padding: 9px;");
  assert.equal(applyStyleDeclarations("color: red", { padding: null }), "color: red");
});

test("text decoding and attribute escaping round-trip the entities the fixtures use", () => {
  assert.equal(decodeArtboardText("1 &lt; 2 &amp;&amp; 3 &gt; 2"), "1 < 2 && 3 > 2");
  assert.equal(decodeArtboardText("&#169; &#x2014; &nbsp;"), "\u00a9 \u2014 \u00a0");
  assert.equal(decodeArtboardText("&unknown;"), "&unknown;");
  assert.equal(escapeArtboardAttribute('a "b" & <c>'), "a &quot;b&quot; &amp; &lt;c&gt;");
  assert.equal(escapeArtboardAttribute("a'b"), "a&#39;b");
  assert.equal(escapeArtboardAttribute(`a'b "c"`), "a&#39;b &quot;c&quot;", "both quote kinds are escaped");
});

const ONE_MEBIBYTE_BUDGET_MS = 25000;

test("a one mebibyte artboard parses, rewrites and digests within a bounded cost", (context) => {
  const block = fixture("mixed.html");
  const repetitions = Math.ceil((1024 * 1024) / Buffer.byteLength(block, "utf8"));
  const source = Array.from({ length: repetitions }, () => block).join("\n");
  const bytes = Buffer.byteLength(source, "utf8");
  assert.ok(bytes >= 1024 * 1024, `the benchmark document is at least one mebibyte (${bytes} bytes)`);
  const startedParse = process.hrtime.bigint();
  const document = parseArtboardDocument(source);
  const parseMs = Number(process.hrtime.bigint() - startedParse) / 1_000_000;
  const startedEdit = process.hrtime.bigint();
  const write = serializeArtboardLive(source, [{ kind: "style", path: "0/1/0/0", declarations: { padding: "12px" } }]);
  const editMs = Number(process.hrtime.bigint() - startedEdit) / 1_000_000;
  const identity = artboardIdentityOf(document);
  const elapsed = Number(process.hrtime.bigint() - startedParse) / 1_000_000;
  context.diagnostic(
    `1 MiB artboard: ${bytes} bytes, ${document.elements.length} nodes, parse ${parseMs.toFixed(0)}ms, edit ${editMs.toFixed(0)}ms, total ${elapsed.toFixed(0)}ms`,
  );
  assert.equal(write.rejected.length, 0);
  assert.equal(write.changes.length, 1);
  assert.equal(write.html.length > source.length, true);
  assert.equal(Object.keys(identity).length, document.elements.length);
  assert.ok(write.bytes >= bytes, "the rewritten document keeps the payload");
  assert.ok(elapsed < ONE_MEBIBYTE_BUDGET_MS, `one mebibyte costs ${elapsed.toFixed(1)}ms`);
  assert.equal(serializeArtboardLive(source, []).html, source);
});

test("interior node ids are the same paths the serializer assigns to the artboard", () => {
  const source = '<div id="root"><p>a</p><span>b</span><figure><img alt="x"></figure></div>';
  const document = parseArtboardDocument(source);
  const frame = createFakeFrame({
    tag: "div",
    attrs: { id: "root" },
    children: [
      { tag: "p", text: "a" },
      { tag: "span", text: "b" },
      { tag: "figure", children: [{ tag: "img", attrs: { alt: "x" } }] },
    ],
  });
  runBridge(interiorBridgeBody({ nonce: "n" }), frame);
  frame.send({
    channel: INTERIOR_CHANNEL,
    version: INTERIOR_VERSION,
    nonce: "n",
    type: "artboard:snapshot",
    requestId: "r1",
  });
  const snapshot = frame.posted.find(
    (message) => (message as Record<string, unknown>).type === "artboard:snapshot:result",
  ) as Record<string, unknown>;
  const ids: string[] = [];
  const walk = (node: { id: string; children: { id: string; children: unknown[] }[] }): void => {
    ids.push(node.id);
    for (const child of node.children) walk(child as never);
  };
  walk((snapshot.snapshot as { root: never }).root);
  assert.deepEqual(
    ids,
    document.elements.map((element) => element.path),
  );
  assert.deepEqual(ids, ["0", "0/0", "0/1", "0/2", "0/2/0"]);
});
