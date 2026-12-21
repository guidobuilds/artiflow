import assert from "node:assert/strict";
import { test } from "node:test";

import { validateDocState, type DocState } from "@artiflow/domain/doc";
import {
  createDocIndexBlock,
  docNodeOwnerMap,
  docScopedState,
  type DocIndexEntry,
} from "@artiflow/domain/doc-navigation";
import {
  renderDocDocx,
  renderDocExportHtml,
  renderDocMarkdown,
  renderDocPlainText,
} from "@artiflow/domain/doc-export";
import { renderDocReading } from "@artiflow/domain/doc-render";
import type { DocReadingLinkDecision, DocReadingRefDecision } from "@artiflow/domain/doc-render";
import { docxXml } from "./helpers/docx-inspect.ts";

const id = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const mainHeading = id(1);
const mainBody = id(2);
const notesHeading = id(20);
const notesTarget = id(21);

const stateOf = (content: unknown[]): DocState => {
  const validated = validateDocState({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
  });
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("unreachable");
  return validated.value;
};

const heading = (nodeId: string, level: number, text: string) => ({
  type: "heading",
  attrs: { nodeId, level },
  content: [{ type: "text", text }],
});

const paragraph = (nodeId: string, content: unknown[]) => ({
  type: "paragraph",
  attrs: { nodeId },
  content,
});

const internalRef = (nodeId: string, targetNodeId: string, label: string) => ({
  type: "internalRef",
  attrs: { nodeId, targetNodeId, label },
});

const materializedIndex = (entries: readonly DocIndexEntry[]) =>
  createDocIndexBlock({
    nodeId: id(3),
    config: { levels: [1, 2], scope: "document" },
    entries,
    mintNodeId: (() => {
      let next = 100;
      return () => id(next++);
    })(),
  });

const main = stateOf([
  heading(mainHeading, 1, "Main heading"),
  materializedIndex([
    { nodeId: mainHeading, level: 1, title: "Main heading", tabId: "main" },
    { nodeId: notesHeading, level: 1, title: "Secret Notes Title", tabId: "notas" },
  ]),
  paragraph(mainBody, [
    internalRef(id(4), notesTarget, "Notes ref"),
    { type: "text", text: " " },
    internalRef(id(5), notesTarget, ""),
  ]),
]);
const notes = stateOf([
  heading(notesHeading, 1, "Secret Notes Title"),
  paragraph(notesTarget, [{ type: "text", text: "Secret Notes Body" }]),
]);
const tabs = [
  { tabId: "main", state: main },
  { tabId: "notas", state: notes },
];

const resolverOf = (selectedTab: string, allowedTabIds: readonly string[] = ["main", "notas"]) => {
  const owners = docNodeOwnerMap(tabs, { allowedTabIds });
  const resolveInternalRef = (ref: { nodeId: string; targetNodeId: string; label: string }): DocReadingRefDecision => {
    const owner = owners.get(ref.targetNodeId);
    if (owner === undefined) return { kind: "out-of-scope" };
    if (owner === selectedTab) return { kind: "link", href: `#${ref.targetNodeId}` };
    return { kind: "link", href: `?tab=${owner}#${ref.targetNodeId}` };
  };
  const resolveLink = (linkRef: { href: string }): DocReadingLinkDecision => {
    if (!linkRef.href.startsWith("#n_")) return { kind: "link" };
    const owner = owners.get(linkRef.href.slice(1));
    return owner === undefined ? { kind: "plain" } : { kind: "link" };
  };
  return { resolveInternalRef, resolveLink };
};

test("document-scope state scoping drops stored index rows and nodes outside the allowed tabs", () => {
  const scoped = docScopedState(main, { tabId: "main", tabs, allowedTabIds: ["main"] });
  const serialized = JSON.stringify(scoped);
  assert.equal(serialized.includes(notesHeading), false, "an out-of-scope index target id never survives");
  assert.equal(serialized.includes(notesTarget), false, "an out-of-scope reference target id never survives");
  assert.equal(serialized.includes("Secret Notes Title"), false, "an out-of-scope heading title never survives");
  assert.ok(serialized.includes("Main heading"));
  assert.ok(serialized.includes("Notes ref"), "the authored label stays as plain text");
  assert.ok(serialized.includes("Reference unavailable"));
  const indexBlock = scoped.doc.content.find(
    (node) => node.type === "bulletList" && node.attrs.index !== undefined,
  ) as { content?: { content?: { content?: { attrs?: { targetNodeId?: string } }[] }[] }[] } | undefined;
  const targets = JSON.stringify(indexBlock);
  assert.ok(targets.includes(mainHeading));
  assert.equal(targets.includes(notesHeading), false);

  const withoutTabs = docScopedState(main, { tabId: "main", allowedTabIds: ["main"] });
  assert.equal(JSON.stringify(withoutTabs).includes("Secret Notes Title"), false);
  assert.equal(JSON.stringify(withoutTabs).includes(notesTarget), false);
});

test("markdown export rebuilds a document index from authorized tabs and never prints out-of-scope ids", () => {
  const restricted = renderDocMarkdown(main, { tabId: "main", tabs, allowedTabIds: ["main"] });
  assert.ok(restricted.includes("Main heading"));
  assert.equal(restricted.includes("Secret Notes Title"), false);
  assert.equal(restricted.includes(notesHeading), false);
  assert.equal(restricted.includes(notesTarget), false, "an empty-label reference never exposes the hidden target");
  assert.ok(restricted.includes("Notes ref"));
  assert.ok(restricted.includes("Reference unavailable"));

  const allowed = renderDocMarkdown(main, { tabId: "main", tabs, allowedTabIds: ["main", "notas"] });
  assert.ok(allowed.includes("Main heading"));
  assert.ok(allowed.includes("Secret Notes Title"), "an authorized tab contributes its heading");
  assert.equal(allowed.includes("Secret Notes Body"), false, "the exported tab keeps its own body");
});

test("HTML, text and DOCX exports share the scoped index and cross-tab reference decisions", async () => {
  const restricted = renderDocReading(main, {
    tabId: "main",
    tabs,
    allowedTabIds: ["main"],
    ...resolverOf("main", ["main"]),
  });
  assert.equal(restricted.ok, true);
  if (!restricted.ok) return;
  assert.equal(restricted.value.html.includes("Secret Notes Title"), false);
  assert.equal(restricted.value.html.includes(notesHeading), false);
  assert.equal(restricted.value.html.includes(notesTarget), false);
  assert.ok(restricted.value.html.includes('data-ref-state="out-of-scope"'));

  const both = renderDocReading(main, {
    tabId: "main",
    tabs,
    allowedTabIds: ["main", "notas"],
    ...resolverOf("main"),
  });
  assert.equal(both.ok, true);
  if (!both.ok) return;
  assert.ok(both.value.html.includes(`?tab=notas#${notesHeading}`), "an authorized tab contributes a linked TOC entry");
  assert.ok(both.value.html.includes(`?tab=notas#${notesTarget}`), "an authorized reference links across tabs");
  assert.equal(both.value.html.includes("Secret Notes Body"), false);

  const restrictedPlain = renderDocPlainText(main, {
    tabId: "main",
    tabs,
    allowedTabIds: ["main"],
    ...resolverOf("main", ["main"]),
  });
  assert.equal(restrictedPlain.includes("Secret Notes Title"), false);
  assert.equal(restrictedPlain.includes(notesTarget), false);
  assert.ok(restrictedPlain.includes("Notes ref"));

  const bothPlain = renderDocPlainText(main, {
    tabId: "main",
    tabs,
    allowedTabIds: ["main", "notas"],
    ...resolverOf("main"),
  });
  assert.ok(bothPlain.includes("Main heading"));
  assert.ok(bothPlain.includes("Secret Notes Title"));
  assert.equal(bothPlain.includes("Secret Notes Body"), false);

  const restrictedHtml = renderDocExportHtml(main, {
    title: "Scope",
    tabId: "main",
    tabs,
    allowedTabIds: ["main"],
    ...resolverOf("main", ["main"]),
  });
  assert.equal(restrictedHtml.ok, true);
  if (restrictedHtml.ok) {
    assert.equal(restrictedHtml.html.includes("Secret Notes Title"), false);
    assert.equal(restrictedHtml.html.includes(notesTarget), false);
    assert.ok(restrictedHtml.html.includes("Reference unavailable"));
  }
  const bothHtml = renderDocExportHtml(main, {
    title: "Scope",
    tabId: "main",
    tabs,
    allowedTabIds: ["main", "notas"],
    ...resolverOf("main"),
  });
  assert.equal(bothHtml.ok, true);
  if (bothHtml.ok) {
    assert.ok(bothHtml.html.includes("Secret Notes Title"));
    assert.equal(bothHtml.html.includes("Secret Notes Body"), false);
  }

  const restrictedDocx = docxXml(
    await renderDocDocx(main, { tabId: "main", tabs, allowedTabIds: ["main"], ...resolverOf("main") }),
  );
  assert.equal(restrictedDocx.documentXml.includes("Secret Notes Title"), false);
  assert.equal(restrictedDocx.documentXml.includes(notesTarget), false);
  const bothDocx = docxXml(
    await renderDocDocx(main, { tabId: "main", tabs, allowedTabIds: ["main", "notas"], ...resolverOf("main") }),
  );
  assert.ok(bothDocx.documentXml.includes("Secret Notes Title"));
  assert.equal(bothDocx.documentXml.includes("Secret Notes Body"), false);
});
