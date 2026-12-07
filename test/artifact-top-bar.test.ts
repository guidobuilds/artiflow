import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const CONTROL = "../apps/dashboard/src/components/chrome/artifact-top-bar.tsx";
const CSS = "../apps/dashboard/src/styles/globals.css";

test("the artifact top bar keeps the shared order of its cells", () => {
  const source = read(CONTROL);
  const order = [
    '<header className="artifact-topbar">',
    "artifact-topbar-back",
    "artifact-topbar-brand",
    "artifact-topbar-title",
    "artifact-topbar-status",
    "artifact-topbar-actions",
  ];
  let previous = -1;
  for (const part of order) {
    const at = source.indexOf(part);
    assert.notEqual(at, -1, `${part} is in the top bar`);
    assert.ok(at > previous, `${part} comes after the previous cell`);
    previous = at;
  }
});

test("the artifact top bar carries the back link, the brand and the title id", () => {
  const source = read(CONTROL);
  assert.match(source, /<a className="artifact-topbar-back" href="\/library" aria-label="Back to library">/);
  assert.match(source, /<Icon name="left" \/>/);
  assert.match(source, /<Logo withWordmark=\{false\} aria-hidden="true" \/>/);
  assert.match(source, /<span>artiflow<\/span>/);
  assert.match(source, /<h1 id=\{titleId\}>\{title\}<\/h1>/);
  assert.match(source, /<span id=\{titleId\}>\{title\}<\/span>/);
});

test("the title opens the shared document menu only when a menu is given", () => {
  const source = read(CONTROL);
  assert.match(source, /menu === undefined \?/);
  assert.match(source, /<Menu\s+label="Document"\s+width=\{260\}/);
  assert.match(source, /<MenuHead>\{menu\.head\}<\/MenuHead>/);
  assert.match(source, /\{menu\.children\}/);
});

test("the actions nav uses its label and keeps the comment control last", () => {
  const source = read(CONTROL);
  const start = source.indexOf('<nav aria-label={actionsLabel} className="artifact-topbar-actions">');
  assert.notEqual(start, -1);
  const end = source.indexOf("</nav>", start);
  const nav = source.slice(start, end);
  assert.match(nav, /\{actions\}/);
  assert.match(nav, /\{comments \? <CommentTopbarControl \{\.\.\.comments\} \/> : null\}/);
  assert.ok(nav.indexOf("{actions}") < nav.indexOf("<CommentTopbarControl"));
  assert.ok(nav.trimEnd().endsWith("<CommentTopbarControl {...comments} /> : null}"));
});

test("the status keeps the live region contract and the danger tone", () => {
  const source = read(CONTROL);
  assert.match(source, /export function TopBarStatus\(/);
  assert.match(source, /role="status" aria-live="polite" className="artifact-status"/);
  assert.match(source, /data-state=\{state\} data-tone=\{tone\}/);
  assert.match(source, /<span className="artifact-status-dot" aria-hidden="true" \/>/);
  const css = read(CSS);
  const status = /\.artifact-status \{[^}]*\}/.exec(css)?.[0];
  assert.ok(status, "the status keeps its rule");
  assert.match(status, /font-size: 12px;/);
  assert.match(status, /color: var\(--fg-subtle\);/);
  assert.match(css, /\.artifact-status\[data-tone="danger"\] \{[^}]*color: var\(--danger-text\);/);
});

test("the artifact top bar is 48px tall in a flex parent and on its own", () => {
  const css = read(CSS);
  const bar = /\.artifact-topbar \{[^}]*\}/.exec(css)?.[0];
  assert.ok(bar, "the top bar keeps its rule");
  assert.match(bar, /flex: 0 0 48px;/);
  assert.match(bar, /height: 48px;/);
  assert.match(bar, /display: flex;/);
  assert.match(bar, /align-items: stretch;/);
  assert.match(bar, /border-bottom: 1px solid var\(--line\);/);
  assert.match(css, /\.artifact-topbar-back \{[^}]*width: 48px;/);
  assert.match(css, /\.artifact-topbar-title h1 \{[^}]*max-width: min\(45vw, 40ch\);/);
  assert.match(css, /\.artifact-topbar-title h1 \{[^}]*text-overflow: ellipsis;/);
  assert.match(css, /\.artifact-topbar-doc > span \{[^}]*text-overflow: ellipsis;/);
  assert.match(css, /\.artifact-topbar-actions \{[^}]*margin-left: auto;/);
  assert.match(css, /\.artifact-topbar-actions \{[^}]*padding: 0 10px;/);
});

test("the artifact top bar keeps visible focus and the responsive cells", () => {
  const css = read(CSS);
  assert.match(
    css,
    /\.artifact-topbar-back:focus-visible,\s*\.artifact-topbar-doc:focus-visible \{[^}]*outline: 2px solid var\(--accent\);/,
  );
  assert.match(css, /\.artifact-topbar-brand \{\s*display: none;/);
  assert.match(css, /\.artifact-topbar \.editor-comments-resolved \{\s*display: none;/);
});

test("the old top bars stay for the pages that still use them", () => {
  const css = read(CSS);
  assert.match(css, /\.editor-topbar \{/);
  assert.match(css, /\.canvas-topbar \{/);
});
