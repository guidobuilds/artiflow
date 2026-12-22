import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { getSchema, Node, type AnyConfig } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";

import type {
  GenerationLiveAnnouncement,
  GenerationLiveAnnouncementTarget,
  GenerationLiveSnapshot,
} from "../apps/dashboard/src/generation-live.ts";
import {
  DOC_ANNOUNCEMENT_REFRESH_META,
  docAnnouncementDecorations,
  docAnnouncementOf,
  docAnnouncementPlugin,
  docAnnouncementTargetIdOf,
  docAnnouncementView,
  type DocAnnouncementTarget,
  type DocEditAnnouncement,
} from "../apps/dashboard/src/document/doc-announcement.ts";

const nodeIdAttribute = { default: null };
const Doc = Node.create({
  name: "doc",
  topNode: true,
  content: "block+",
  addAttributes: () => ({ schemaVersion: { default: 1 } }),
});
const Text = Node.create({ name: "text", group: "inline" });
const Paragraph = Node.create({
  name: "paragraph",
  group: "block",
  content: "inline*",
  addAttributes: () => ({ nodeId: nodeIdAttribute }),
});
const Heading = Node.create({
  name: "heading",
  group: "block",
  content: "inline*",
  addAttributes: () => ({ nodeId: nodeIdAttribute, level: { default: 1 } }),
});
const schema = getSchema([Doc, Text, Paragraph, Heading] satisfies AnyConfig[]);

const docOf = (blocks: Record<string, unknown>[]): ProseMirrorNode =>
  schema.nodeFromJSON({ type: "doc", attrs: { schemaVersion: 1 }, content: blocks });

const paragraph = (nodeId: string, text: string) => ({
  type: "paragraph",
  attrs: { nodeId },
  content: text === "" ? [] : [{ type: "text", text }],
});

const heading = (nodeId: string, text: string, level = 1) => ({
  type: "heading",
  attrs: { nodeId, level },
  content: [{ type: "text", text }],
});

const rangeOf = (doc: ProseMirrorNode, nodeId: string): { from: number; to: number; contentEnd: number } => {
  let found: { from: number; to: number; contentEnd: number } | null = null;
  doc.forEach((node, offset) => {
    if (found !== null || node.attrs.nodeId !== nodeId) return;
    found = { from: offset, to: offset + node.nodeSize, contentEnd: offset + 1 + node.content.size };
  });
  assert.ok(found, `node ${nodeId} exists`);
  return found;
};

const ANNOUNCED_AT = "2026-12-21T10:00:00.000Z";
const rawAnnouncementOf = (
  target: GenerationLiveAnnouncementTarget,
  overrides: Partial<GenerationLiveAnnouncement> = {},
): GenerationLiveAnnouncement => ({
  announcementId: "ann_doc_1",
  artifactId: "artifact-1",
  tabId: "main",
  kind: "doc",
  target,
  createdAt: ANNOUNCED_AT,
  expiresAt: new Date(Date.parse(ANNOUNCED_AT) + 30_000).toISOString(),
  ...overrides,
});

const announcementOf = (
  target: DocAnnouncementTarget,
  overrides: Partial<DocEditAnnouncement> = {},
): DocEditAnnouncement => ({ ...rawAnnouncementOf(target, overrides), kind: "doc", target });

const snapshotOf = (announcement: GenerationLiveAnnouncement | null): GenerationLiveSnapshot => ({
  progressSeq: 0,
  shareableSeq: 0,
  generation: null,
  shareable: null,
  announcement,
});

const attrsOf = (entry: unknown): Record<string, string> | undefined =>
  (entry as { type?: { attrs?: Record<string, string> } }).type?.attrs;

test("a replace-block announcement highlights the structured node and adds the accessible cursor widget", () => {
  const doc = docOf([
    heading("n_title", "Titulo"),
    paragraph("n_target", "Target paragraph"),
    paragraph("n_other", "Other"),
  ]);
  const targetRange = rangeOf(doc, "n_target");
  const decorations = docAnnouncementDecorations(
    doc,
    announcementOf({ kind: "replace-block", blockId: "n_target" }),
  ).find();
  assert.equal(decorations.length, 2);
  const nodeDecoration = decorations.find((entry) => attrsOf(entry)?.class === "af-agent-blink");
  assert.ok(nodeDecoration, "the announced block blinks");
  assert.equal(nodeDecoration.from, targetRange.from);
  assert.equal(nodeDecoration.to, targetRange.to);
  assert.equal(attrsOf(nodeDecoration)?.["data-agent-announcement"], "replace-block");
  const widget = decorations.find((entry) => entry.spec?.key === "af-agent-announcement-replace-block-n_target");
  assert.ok(widget, "the Agent cursor widget is attached to the announced block");
  assert.equal(widget.from, targetRange.contentEnd);
  assert.equal(widget.spec?.side, 1);
  assert.equal(widget.spec?.ignoreSelection, true);
  assert.equal(typeof widget.spec?.stopEvent, "function");
  assert.equal(widget.spec?.stopEvent?.({} as Event), true);
  const widgetNode = widget as unknown as { type: { toDOM?: () => HTMLElement } };
  assert.equal(typeof widgetNode.type.toDOM, "function");
  assert.equal(docAnnouncementDecorations(doc, null).find().length, 0);
  assert.equal(
    docAnnouncementDecorations(doc, announcementOf({ kind: "replace-block", blockId: "n_missing" })).find().length,
    0,
    "a lost target draws no highlight or cursor",
  );
});

test("an insert-block announcement places its cursor after the structured anchor or at the document end", () => {
  const doc = docOf([paragraph("n_first", "First"), paragraph("n_second", "Second")]);
  const firstRange = rangeOf(doc, "n_first");
  const anchored = docAnnouncementDecorations(
    doc,
    announcementOf({ kind: "insert-block", afterBlockId: "n_first" }),
  ).find();
  assert.equal(anchored.length, 1, "inserting after a block highlights only the cursor");
  assert.equal(attrsOf(anchored[0])?.class, undefined);
  const widget = anchored[0];
  assert.equal(widget?.from, firstRange.to);
  assert.equal(widget?.spec?.key, "af-agent-announcement-insert-block-n_first");
  const atEnd = docAnnouncementDecorations(doc, announcementOf({ kind: "insert-block" })).find();
  assert.equal(atEnd.length, 1);
  assert.equal(atEnd[0]?.from, doc.content.size);
  assert.equal(atEnd[0]?.spec?.key, "af-agent-announcement-insert-block-end");
  assert.equal(
    docAnnouncementDecorations(doc, announcementOf({ kind: "insert-block", afterBlockId: "n_missing" })).find().length,
    0,
    "an unknown insert anchor clears the cursor",
  );
});

test("document announcements pass only for the doc kind, the active tab, the live TTL and block targets", () => {
  const replace = announcementOf({ kind: "replace-block", blockId: "n_target" });
  const live = snapshotOf(replace);
  const now = Date.parse(ANNOUNCED_AT);
  assert.equal(docAnnouncementOf(live, { tabId: "main", nowMs: now })?.announcementId, "ann_doc_1");
  assert.equal(docAnnouncementOf(live, { tabId: "chapter", nowMs: now }), null, "other tabs never inherit it");
  assert.equal(docAnnouncementOf(live, { tabId: "main", nowMs: now + 30_000 }), null, "expired announcements vanish");
  assert.equal(docAnnouncementOf(snapshotOf(null), { tabId: "main", nowMs: now }), null);
  const canvas = rawAnnouncementOf({ kind: "add-frame", pageId: "page-1" }, { kind: "canvas" });
  assert.equal(docAnnouncementOf(snapshotOf(canvas), { tabId: "main", nowMs: now }), null);
  assert.equal(docAnnouncementView(canvas), null);
  const docWithFrame = rawAnnouncementOf({ kind: "edit-frame", frameId: "frame-1" });
  assert.equal(docAnnouncementView(docWithFrame), null, "a frame target is not a Doc announcement");
  assert.equal(docAnnouncementTargetIdOf(announcementOf({ kind: "replace-block", blockId: "n_target" })), "n_target");
  assert.equal(docAnnouncementTargetIdOf(announcementOf({ kind: "insert-block", afterBlockId: "n_first" })), "n_first");
  assert.equal(docAnnouncementTargetIdOf(announcementOf({ kind: "insert-block" })), null);
  assert.equal(docAnnouncementTargetIdOf(null), null);
});

test("refreshing the announcement decorations changes no document content, history entry or selection", () => {
  const doc = docOf([paragraph("n_target", "Target paragraph")]);
  const range = rangeOf(doc, "n_target");
  const selection = TextSelection.create(doc, range.contentEnd);
  let current: DocEditAnnouncement | null = null;
  const plugin = docAnnouncementPlugin({ announcement: () => current });
  const state = EditorState.create({ schema, doc, selection, plugins: [plugin] });
  const pluginKey = (plugin as unknown as { key?: string }).key;
  const decorationCount = (value: EditorState): number => {
    const found = value.plugins.find((entry) => (entry as unknown as { key?: string }).key === pluginKey);
    const decorations = found?.props.decorations;
    if (found === undefined || typeof decorations !== "function") return 0;
    const result = decorations.call(found, value) as { find?: () => unknown[] } | null | undefined;
    return result?.find?.().length ?? 0;
  };
  assert.equal(decorationCount(state), 0, "the plugin refreshes only when the editor updates");
  current = announcementOf({ kind: "replace-block", blockId: "n_target" });
  const refreshed = state.apply(state.tr.setMeta(DOC_ANNOUNCEMENT_REFRESH_META, true).setMeta("addToHistory", false));
  assert.equal(decorationCount(refreshed), 2);
  assert.equal(refreshed.doc.eq(state.doc), true, "content is untouched");
  assert.equal(refreshed.selection.eq(state.selection), true, "selection is untouched");
  current = null;
  const cleared = refreshed.apply(
    refreshed.tr.setMeta(DOC_ANNOUNCEMENT_REFRESH_META, true).setMeta("addToHistory", false),
  );
  assert.equal(decorationCount(cleared), 0);
  assert.equal(cleared.doc.eq(state.doc), true);
  assert.equal(cleared.selection.eq(state.selection), true);
});

test("reduced motion disables the announcement cursor and blink animations", () => {
  const css = readFileSync(new URL("../apps/dashboard/src/styles/globals.css", import.meta.url), "utf8");
  const reduced = css.split("@media (prefers-reduced-motion: reduce)").slice(1).join("\n");
  assert.match(reduced, /\.markdown-editor \.af-agent-caret,/);
  assert.match(reduced, /\.markdown-editor \.af-agent-blink-gap,/);
  assert.match(reduced, /\.markdown-editor \.af-agent-blink \{[\s\S]*animation: none;/);
  assert.match(css, /\.markdown-editor \.af-agent-announcement \{[\s\S]*pointer-events: none;/);
});

test("the structured editor wires announcements to tab-scoped presence, permissions and the structured block id", () => {
  const page = readFileSync(new URL("../apps/dashboard/src/document/doc-editor-page.tsx", import.meta.url), "utf8");
  const presence = readFileSync(new URL("../apps/dashboard/src/document/doc-presence-ui.tsx", import.meta.url), "utf8");
  const announcement = readFileSync(
    new URL("../apps/dashboard/src/document/doc-announcement.ts", import.meta.url),
    "utf8",
  );
  assert.match(page, /useActiveAnnouncement\(liveSnapshot, "doc", tabId\)/);
  assert.match(
    page,
    /canEdit && !embed && !localPermissionLost \? docAnnouncementView\(activeDocAnnouncement\) : null/,
  );
  assert.match(page, /docAnnouncementExtension\(\{ announcement: \(\) => docAnnouncementRef\.current \}\)/);
  assert.match(page, /targetId=\{presenceTargetId\}/);
  assert.match(page, /useDocPresenceFollow\(\{[\s\S]*?targetId: presenceTargetId/);
  assert.match(page, /setMeta\(DOC_ANNOUNCEMENT_REFRESH_META, true\)/);
  assert.match(page, /\.setMeta\("addToHistory", false\)/);
  assert.match(presence, /const followTargetId = targetId !== undefined \? targetId : \(mcp\?\.targetId \?\? null\)/);
  assert.match(
    presence,
    /const canFollow = mcp !== null && isPhaseLive\(mcp\.phase\) && \(followTargetId !== null \|\| following\)/,
  );
  assert.equal(announcement.includes(".focus("), false, "announcements never move focus");
  assert.equal(announcement.includes("scrollIntoView"), false, "announcements never scroll by themselves");
  assert.equal(announcement.includes("pending-blocks"), false, "the legacy Markdown editor is not reintroduced");
  assert.equal(announcement.includes("markdown-editor"), false);
});
