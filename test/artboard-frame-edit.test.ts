import assert from "node:assert/strict";
import { test } from "node:test";

import { ARTBOARD_OP_CONTENT_MAX_BYTES } from "@artiflow/domain/artboard-edits";
import { editArtboardHtml } from "@artiflow/domain/artboard-frame-edit";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";

const HTML =
  '<!doctype html>\n<html><head><title>Home</title></head><body><main><p class="lead">Text</p><button>Buy</button></main></body></html>';

const PARAGRAPH = "0/1/0/0";
const MAIN = "0/1/0";
const BODY = "0/1";

const edit = (
  ops: unknown,
  options: { readonly html?: string; readonly digest?: string; readonly maxBytes?: number } = {},
) => {
  const html = options.html ?? HTML;
  return editArtboardHtml({
    html,
    expectedHtmlDigest: options.digest ?? sceneArtboardDigest(html),
    ops,
    maxBytes: options.maxBytes ?? 1_048_576,
  });
};

test("a style patch stores the canonical html and reports the digest of what it stored", () => {
  const outcome = edit([
    { kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "inline-style", name: "color", value: "#ff0000" }] },
  ]);
  assert.equal(outcome.ok, true);
  if (!outcome.ok) throw new Error("unreachable");
  assert.equal(outcome.changed, true);
  assert.equal(outcome.applied, 1);
  assert.match(outcome.html, /<p class="lead" style="color: #ff0000">Text<\/p>/);
  assert.equal(outcome.htmlDigest, sceneArtboardDigest(outcome.html));
});

test("a text patch writes the element's own text and escapes it", () => {
  const outcome = edit([{ kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "text", value: "Comprar & pagar" }] }]);
  assert.equal(outcome.ok, true);
  if (!outcome.ok) throw new Error("unreachable");
  assert.match(outcome.html, /<p class="lead">Comprar &amp; pagar<\/p>/);
});

test("a batch that changes no byte keeps the stored html instead of reserializing it", () => {
  const outcome = edit([{ kind: "tag", nodeId: PARAGRAPH, tag: "p" }]);
  assert.equal(outcome.ok, true);
  if (!outcome.ok) throw new Error("unreachable");
  assert.deepEqual([outcome.changed, outcome.applied], [false, 0]);
  assert.equal(outcome.html, HTML, "the stored html is returned untouched, byte for byte");
  assert.equal(outcome.htmlDigest, sceneArtboardDigest(HTML));
});

test("a digest that is not the stored one refuses with the digest to reconcile against", () => {
  const outcome = edit([{ kind: "remove", nodeId: PARAGRAPH }], { digest: "0".repeat(64) });
  assert.equal(outcome.ok, false);
  if (outcome.ok) throw new Error("unreachable");
  assert.deepEqual(outcome.refusal, { error: "stale_artboard", currentHtmlDigest: sceneArtboardDigest(HTML) });
});

test("a digest that is not a sha256 is refused before the batch is read", () => {
  const outcome = edit([{ kind: "remove", nodeId: PARAGRAPH }], { digest: "abc" });
  assert.equal(outcome.ok, false);
  if (outcome.ok) throw new Error("unreachable");
  assert.deepEqual(outcome.refusal, { error: "invalid_html_digest" });
});

test("a failing element operation names its reason, index and node", () => {
  const outcome = edit([
    { kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "text", value: "Kept" }] },
    { kind: "remove", nodeId: BODY },
  ]);
  assert.equal(outcome.ok, false);
  if (outcome.ok) throw new Error("unreachable");
  assert.equal(outcome.refusal.error, "edit_rejected");
  if (outcome.refusal.error !== "edit_rejected") throw new Error("unreachable");
  assert.deepEqual(outcome.refusal.rejection, { index: 1, kind: "remove", nodeId: BODY, reason: "guarded" });
});

test("a content over the element cap is an element rejection, not a size limit", () => {
  const outcome = edit([
    { kind: "content", nodeId: MAIN, html: `<p>${"x".repeat(ARTBOARD_OP_CONTENT_MAX_BYTES)}</p>` },
  ]);
  assert.equal(outcome.ok, false);
  if (outcome.ok) throw new Error("unreachable");
  assert.equal(outcome.refusal.error, "edit_rejected");
  if (outcome.refusal.error !== "edit_rejected") throw new Error("unreachable");
  assert.deepEqual(
    [outcome.refusal.rejection.reason, outcome.refusal.rejection.kind, outcome.refusal.rejection.index],
    ["too-large", "content", 0],
  );
});

test("a result over the artboard cap is refused as too large with the cap that applied", () => {
  const outcome = edit(
    [{ kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "inline-style", name: "color", value: "#00ff00" }] }],
    { maxBytes: 60 },
  );
  assert.equal(outcome.ok, false);
  if (outcome.ok) throw new Error("unreachable");
  assert.deepEqual(outcome.refusal, { error: "too_large", maxBytes: 60 });
});
