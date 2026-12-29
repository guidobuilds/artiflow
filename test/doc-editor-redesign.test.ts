import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { replaceDocMatch, setDocIndexConfig } from "../packages/domain/src/doc/doc-navigation.ts";
import { validateDocState, type DocState } from "../packages/domain/src/doc/doc.ts";
import { DOC_INDEX_DEFAULT_CONFIG } from "../apps/dashboard/src/doc/doc-actions.ts";
import { docEditorSource } from "./helpers/doc-source.ts";
import { dashboardCss } from "./helpers/dashboard-css.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const docFile = (name: string): string => read(`../apps/dashboard/src/doc/${name}`);
const HEADER = docFile("doc-header.tsx");
const MODE = docFile("doc-mode-selector.tsx");
const INSERT_MENU = docFile("doc-insert-menu.tsx");
const DIALOGS = docFile("doc-insert-dialogs.tsx");
const TOOLBAR = docFile("doc-toolbar.tsx");
const UI_PARTS = [
  HEADER,
  MODE,
  INSERT_MENU,
  DIALOGS,
  TOOLBAR,
  docFile("doc-selection-bar.tsx"),
  docFile("doc-slash-menu.tsx"),
  docFile("doc-table-menu.tsx"),
  docFile("doc-viewport-hooks.ts"),
];
const PAGE = docEditorSource();
const CHROME = read("../apps/dashboard/src/doc/doc-side-panel.tsx");
const CSS = dashboardCss();
const EXT = read("../apps/dashboard/src/doc/doc-extensions.ts");
const SUGGESTIONS = read("../apps/dashboard/src/doc/doc-suggestions.tsx");
const EDITOR_PAGE = read("../apps/dashboard/src/doc/EditorPage.tsx");

const id = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const stateOf = (content: unknown[]): DocState => {
  const validated = validateDocState({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
  });
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
};

const heading = (nodeId: string, level: number, text: string) => ({
  type: "heading",
  attrs: { nodeId, level },
  content: [{ type: "text", text }],
});

const paragraph = (nodeId: string, text: string) => ({
  type: "paragraph",
  attrs: { nodeId },
  content: text === "" ? [] : [{ type: "text", text }],
});

test("the title auto-sizes to its text with no fixed minimum and keeps Enter and Escape", () => {
  assert.match(HEADER, /doc-title-measure/);
  assert.match(HEADER, /Math\.max\(24, Math\.ceil\(titleWidth\) \+ 22\)/);
  assert.match(HEADER, /Math\.ceil\(titleWidth\) \+ 22/);
  assert.match(HEADER, /getBoundingClientRect\(\)\.width/);
  assert.equal(/min-width:\s*80px/.test(CSS), false);
  assert.match(CSS, /\.doc-title-input \{[\s\S]*max-width: min\(480px, 40vw\);/);
  assert.match(CSS, /@media \(max-width: 900px\) \{[\s\S]*\.doc-title-input \{[\s\S]*width: 100% !important;/);
  assert.match(HEADER, /event\.key === "Enter"[\s\S]*onTitleEnter\?\.\(\)/);
  assert.match(HEADER, /event\.key === "Escape"[\s\S]*cancelRename\.current = true/);
  assert.match(HEADER, /The name could not be saved\. Press Enter to try again\./);
});

test("the document menu sits beside the title with the full action set", () => {
  assert.match(HEADER, /className="doc-title-menu"/);
  assert.match(HEADER, /label=\{`Menu: \$\{title\}`\}/);
  for (const label of [
    "Rename",
    "Copy link",
    "Find and replace",
    "Keyboard shortcuts",
    "Export",
    "Read full screen",
    "Reload",
    "Delete",
  ]) {
    assert.ok(HEADER.includes(label), `document menu offers ${label}`);
  }
  assert.match(HEADER, /ArtifactDeleteWindow/);
  assert.match(HEADER, /copyPageLink\(onNotice\)/);
  assert.match(HEADER, /exportUrl\(artifactId, format, currentTabId \?\? undefined\)/);
  assert.match(HEADER, /The PDF could not be created\./);
  assert.match(HEADER, /label: "Try again"/);
});

test("the mode selector is one control with descriptions and a check mark", () => {
  assert.match(MODE, /export function DocModeSelector/);
  assert.match(MODE, /aria-label=\{`Mode: \$\{MODE_LABEL\[mode\]\}`\}/);
  assert.match(MODE, /Edit document directly/);
  assert.match(MODE, /Edits become suggestions/);
  assert.match(MODE, /Read or print final document/);
  assert.match(MODE, /DropdownMenuRadioGroup value=\{mode\}/);
  assert.match(MODE, /DropdownMenuRadioItem[\s\S]*value="editing"/);
  assert.match(MODE, /canSuggest[\s\S]*value="suggesting"/);
  assert.match(MODE, /value="viewing"/);
  assert.match(MODE, /description=\{MODE_DESCRIPTION\.editing\}/);
  const menu = read("../apps/dashboard/src/components/ui/dropdown-menu.tsx");
  assert.match(menu, /MenuPrimitive\.ItemIndicator/);
  assert.match(PAGE, /<DocModeSelector/);
  assert.match(PAGE, /const modeValue: DocModeValue/);
});

test("the outline floats left, collapses without moving the page and holds only headings", () => {
  assert.match(CHROME, /export function DocOutlinePanel/);
  assert.match(CHROME, /aria-label="Outline"/);
  assert.match(CHROME, /aria-label="Collapse outline"/);
  assert.match(CHROME, /aria-current=\{active \? "location" : undefined\}/);
  assert.match(CHROME, /22 \+ Math\.min\(5, Math\.max\(0, entry\.level - 1\)\) \* 10/);
  assert.match(CHROME, /onSelectInTab/);
  assert.match(CHROME, /aria-expanded=\{!isCollapsed\}/);
  const outline = CHROME.slice(
    CHROME.indexOf("export function DocOutlinePanel"),
    CHROME.indexOf("export type DocFindBarProps"),
  );
  for (const forbidden of [
    "Insert index",
    "Include level",
    "Index scope",
    "Move section",
    "Insert reference",
    "Duplicate",
    "Delete",
  ]) {
    assert.equal(outline.includes(forbidden), false, `outline must not offer ${forbidden}`);
  }
  assert.match(CSS, /\.doc-outline \{[\s\S]*position: absolute;[\s\S]*left: 16px;/);
  assert.match(CSS, /\.doc-outline-list \{[^}]*grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(CSS, /\.doc-outline-open \{[^}]*left: 16px;\s*top: 12px;/);
  assert.match(
    CSS,
    /@media \(min-width: 681px\) and \(max-width: 960px\) \{\s*\.doc-outline,\s*\.doc-outline-open \{\s*left: auto;\s*right: 16px;/,
  );
  assert.match(PAGE, /activeHeadingId/);
  assert.match(PAGE, /querySelectorAll<HTMLElement>\("h1,h2,h3,h4,h5,h6"\)/);
  assert.match(PAGE, /<DocOutlinePanel/);
  assert.match(PAGE, /aria-label="Show outline"/);
});

test("the outline aligns the jumped heading near the top and marks the last section at the bottom", () => {
  assert.match(PAGE, /const maxScroll = scroller\.scrollHeight - scroller\.clientHeight;/);
  assert.match(PAGE, /scroller\.scrollTop >= maxScroll - 2/);
  assert.match(PAGE, /const top = scroller\.scrollTop \+ \(elementRect\.top - scrollerRect\.top\) - 24;/);
  assert.match(PAGE, /scroller\.scrollTo\(\{ top: Math\.max\(0, top\), behavior: "smooth" \}\);/);
});

test("heading references become a separate focusable link without touching the heading", () => {
  assert.match(
    PAGE,
    /if \(parentName === "heading"\) \{[\s\S]*?insertReferenceAfter\(state, headingId \?\? activeBlockId, entry\.nodeId, label\)/,
  );
  assert.match(
    EXT,
    /class: "doc-internal-ref",\s*role: "link",\s*tabindex: "0",\s*"aria-label": `Reference to \$\{label\}`/,
  );
  assert.match(
    PAGE,
    /event\.target instanceof Element \? event\.target\.closest\("\[data-ref-target\]"\) : null;[\s\S]*?callbacksRef\.current\.followRef\(targetNodeId\)/,
  );
  assert.match(CSS, /\.doc-internal-ref \{[^}]*font-size: 12px;/);
  assert.match(CSS, /\.doc-internal-ref:focus-visible \{/);
});

test("suggestions polling stays off for readers and stops after a refusal or lock", () => {
  assert.match(
    SUGGESTIONS,
    /const suggestionsAllowed = role === "owner" \|\| role === "editor" \|\| role === "commenter";/,
  );
  assert.match(SUGGESTIONS, /enabled: suggestionsAllowed && !locked/);
  assert.match(SUGGESTIONS, /retry: false/);
  assert.match(
    SUGGESTIONS,
    /refetchInterval: \(query\) =>\s*\(?query\.state\.status === "error" \|\| !suggestionsAllowed \|\| locked \? false : 3000\)?/,
  );
  assert.match(SUGGESTIONS, /hideControl \|\| !suggestionsAllowed \? null :/);
  assert.match(SUGGESTIONS, /open && suggestionsAllowed \?/);
});

test("tabs dock at the bottom left with menu actions and deleted tabs recovery", () => {
  assert.match(CHROME, /export function DocTabsDock/);
  assert.match(CHROME, /aria-label="Tabs"/);
  assert.match(CHROME, /aria-label="Add tab"/);
  assert.match(CHROME, /aria-label="Deleted tabs"/);
  assert.match(CHROME, /No deleted tabs\./);
  assert.match(CHROME, /Recover tab: \$\{entry\.name\}/);
  assert.match(CHROME, /Rename tab: \$\{label\}/);
  assert.match(CHROME, /Duplicate tab: \$\{label\}/);
  assert.match(CHROME, /Move tab up: \$\{label\}/);
  assert.match(CHROME, /Move tab down: \$\{label\}/);
  assert.match(CHROME, /Delete tab: \$\{label\}/);
  assert.match(CSS, /\.doc-tabs-dock \{[\s\S]*left: 16px;[\s\S]*bottom: 16px;/);
  assert.match(PAGE, /<DocTabsDock/);
});

test("zoom docks at the bottom right and persists the preference with keyboard shortcuts", () => {
  assert.match(PAGE, /aria-label="Page zoom"/);
  assert.match(PAGE, /aria-label="Zoom out"/);
  assert.match(PAGE, /aria-label="Zoom in"/);
  assert.match(PAGE, /aria-label="Back to 100%"/);
  assert.match(PAGE, /aria-label="Fit to screen"/);
  assert.match(PAGE, /pageZoomLabel\(zoom\)/);
  assert.match(PAGE, /writePageZoom\(browserPageZoomStorage\(\), clamped\)/);
  assert.match(PAGE, /"--doc-page-zoom": String\(zoom\)/);
  assert.match(PAGE, /nextPageZoom\(zoomRef\.current, 1\)/);
  assert.match(PAGE, /event\.key === "0"/);
  assert.match(CSS, /\.doc-zoom-dock \{[\s\S]*right: 16px;[\s\S]*bottom: 16px;/);
  assert.match(CSS, /\.doc-zoom-dock \{[\s\S]*height: 46px;[\s\S]*border-radius: 13px;/);
});

test("find and replace floats, opens with Cmd/Ctrl+F, replaces once or all and closes with Escape", () => {
  assert.match(CHROME, /export function DocFindBar/);
  assert.match(CHROME, /aria-label="Find and replace"/);
  assert.match(CHROME, /placeholder="Find in this tab"/);
  assert.match(CHROME, /aria-label="Case sensitive"/);
  assert.match(CHROME, /aria-label="Previous match"/);
  assert.match(CHROME, /aria-label="Next match"/);
  assert.match(CHROME, /aria-label="Replace with"/);
  assert.match(CHROME, /aria-label="Close find"/);
  assert.match(CHROME, />\s*Replace\s*</);
  assert.match(CHROME, /Replace all/);
  assert.match(CHROME, /1 match in protected blocks is skipped when replacing\./);
  assert.match(CHROME, /Every match is in a protected block\. Unprotect it to replace\./);
  assert.match(CHROME, /The replacement could not be saved\. Nothing was changed\./);
  assert.match(PAGE, /event\.key\.toLowerCase\(\) === "f"/);
  assert.match(PAGE, /openFind\(\)/);
  assert.match(PAGE, /<DocFindBar/);
  assert.match(PAGE, /onReplaceMatch=\{replaceSingleMatch\}/);
  assert.match(CSS, /\.doc-find \{[\s\S]*position: absolute;[\s\S]*right: 16px;[\s\S]*z-index: 45;/);
  assert.match(CSS, /\.doc-find \{[\s\S]*z-index: 45;/);
});

test("the insert menu groups blocks with search and offers the table of contents and section references", () => {
  assert.match(INSERT_MENU, /export function DocInsertMenu/);
  assert.match(INSERT_MENU, /aria-label="Find a block"/);
  assert.match(INSERT_MENU, /INSERT_GROUPS/);
  assert.match(INSERT_MENU, /aria-label=\{group\.label\}/);
  assert.match(INSERT_MENU, /label="Insert"/);
  const controls = read("../apps/dashboard/src/doc/doc-controls.ts");
  assert.match(controls, /label: "Table of contents", icon: "list", hint: "Every heading in the document"/);
  assert.match(controls, /id: "reference", label: "Reference to section"/);
  assert.match(controls, /label: "Basic"/);
  assert.match(controls, /label: "Document"/);
  assert.match(controls, /label: "Media and data"/);
  assert.match(controls, /label: "Inline"/);
  const actions = read("../apps/dashboard/src/doc/doc-actions.ts");
  assert.match(
    actions,
    /DOC_INDEX_DEFAULT_CONFIG: DocIndexConfig = \{\s*levels: \[1, 2, 3, 4, 5, 6\],\s*scope: "document",\s*\}/,
  );
  assert.deepEqual(DOC_INDEX_DEFAULT_CONFIG, { levels: [1, 2, 3, 4, 5, 6], scope: "document" });
  assert.match(PAGE, /if \(kind === "reference"\) \{[\s\S]*setReferenceDialog\(\{ mode: "inline" \}\)/);
  assert.match(PAGE, /<DocReferencePicker/);
  assert.match(CHROME, /export function DocReferencePicker/);
  assert.match(CHROME, /aria-label="Reference to section"/);
  assert.match(CHROME, /Add a heading first to reference it\./);
});

test("the table of contents settings are contextual and moving a section lives in the heading menu", () => {
  assert.match(CHROME, /export function DocIndexSettings/);
  assert.match(CHROME, /The table of contents is generated and cannot be edited\. Change the headings instead\./);
  assert.match(CHROME, /Keep at least one heading level\./);
  assert.match(CHROME, /aria-label={`Include level \$\{level\}`}/);
  assert.match(CHROME, /aria-label="Index scope"/);
  assert.match(PAGE, /<DocIndexSettings/);
  assert.match(PAGE, /setDocIndexConfig/);
  assert.match(PAGE, /Move section up/);
  assert.match(PAGE, /Move section down/);
  assert.match(PAGE, /docSectionOrderAfterMove/);
  assert.match(PAGE, /Reference to section/);
});

test("tabs, references and table of contents read authorized tabs without mixing revisions", () => {
  assert.match(PAGE, /const otherTabStates = useMemo/);
  assert.match(PAGE, /getDocument\(artifactId, tab\.tabId\)/);
  assert.match(PAGE, /const outlineTabs: DocOutlineTab\[\] = useMemo/);
  assert.match(PAGE, /docOutline\(other\.state\)/);
  assert.match(PAGE, /tabsWithStateRef\.current\(state\)/);
  assert.match(PAGE, /refreshDocIndexBlocks\(next, \{ tabId, tabs: tabsWithStateRef\.current\(next\) \}\)/);
  assert.match(PAGE, /jumpToTabNode/);
  assert.match(PAGE, /artiflow:doc-ref-jump/);
  assert.match(PAGE, /That section no longer exists\./);
});

test("the legacy markdown fallback is gone and unsupported kinds get one generic error", () => {
  assert.equal(EDITOR_PAGE.includes("legacy Markdown"), false);
  assert.equal(EDITOR_PAGE.includes("HTML artifacts use the viewer"), false);
  assert.match(EDITOR_PAGE, /This document type is not supported by the document editor\./);
  assert.equal(EDITOR_PAGE.includes("documentError"), true);
});

test("the product does not embed the prototype HTML or mocks", () => {
  for (const source of [...UI_PARTS, PAGE, CHROME]) {
    assert.equal(source.includes("Simulate offline"), false);
    assert.equal(source.includes("prototipo.html"), false);
    assert.equal(source.includes("docs-editor.scene.json"), false);
  }
  assert.match(CSS, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(CSS, /@media \(max-width: 900px\)/);
  assert.match(CSS, /@media \(max-width: 680px\)/);
});

test("section references keep their target and resolve, and TOC settings rebuild the index", () => {
  const base = stateOf([heading(id(1), 1, "Plan"), paragraph(id(2), "Body text"), heading(id(3), 2, "Goals")]);
  const ref = {
    type: "paragraph",
    attrs: { nodeId: id(9) },
    content: [{ type: "internalRef", attrs: { nodeId: id(10), targetNodeId: id(3), label: "Goals" } }],
  };
  const withRef = stateOf([heading(id(1), 1, "Plan"), paragraph(id(2), "Body text"), heading(id(3), 2, "Goals"), ref]);
  assert.ok(withRef);

  const replaced = replaceDocMatch(base, {
    blockNodeId: id(2),
    start: 0,
    end: 4,
    replacement: "Copy",
    lockedNodeIds: [],
  });
  assert.equal(replaced.ok, true);
  if (replaced.ok) {
    assert.equal(replaced.value.replacements, 1);
    const paragraphNode = replaced.value.state.doc.content[1] as { content?: { text?: string }[] };
    assert.equal(paragraphNode.content?.[0]?.text, "Copy text");
    assert.deepEqual(replaced.value.affectedNodeIds, [id(2)]);
  }
  const locked = replaceDocMatch(base, {
    blockNodeId: id(2),
    start: 0,
    end: 4,
    replacement: "Copy",
    lockedNodeIds: [id(2)],
  });
  assert.equal(locked.ok, true);
  if (locked.ok) assert.equal(locked.value.replacements, 0);

  const toc = stateOf([
    heading(id(1), 1, "Plan"),
    paragraph(id(2), "Body text"),
    heading(id(3), 2, "Goals"),
    {
      type: "bulletList",
      attrs: { nodeId: id(4), index: { levels: [1, 2], scope: "tab" } },
      content: [
        {
          type: "listItem",
          attrs: { nodeId: id(5) },
          content: [
            {
              type: "paragraph",
              attrs: { nodeId: id(6) },
              content: [{ type: "internalRef", attrs: { nodeId: id(7), targetNodeId: id(1), label: "Plan" } }],
            },
          ],
        },
      ],
    },
  ]);
  const configured = setDocIndexConfig(
    toc,
    id(4),
    { levels: [1, 2, 3, 4, 5, 6], scope: "document" },
    { tabId: "main" },
  );
  assert.equal(configured.ok, true);
  if (configured.ok) {
    const block = configured.value.doc.content[3] as { attrs?: { index?: unknown }; content?: unknown[] };
    assert.deepEqual(block.attrs?.index, { levels: [1, 2, 3, 4, 5, 6], scope: "document" });
    const topItems = (block.content ?? []) as { content?: { type?: string; content?: unknown[] }[] }[];
    assert.equal(topItems.length, 1);
    const nested = topItems[0]?.content?.find((child) => child.type === "bulletList");
    assert.equal((nested?.content ?? []).length, 1);
  }
  const empty = setDocIndexConfig(toc, id(4), { levels: [], scope: "document" });
  assert.equal(empty.ok, false);
});

test("header orders people, comments, suggestions, history, publish and share like Canvas", () => {
  assert.match(HEADER, /data-testid="doc-header-people"/);
  const header = HEADER.slice(
    HEADER.indexOf('<div className="doc-header-actions'),
    HEADER.indexOf("{!embed && canShare ? ("),
  );
  const order = [
    '<span className="doc-header-people"',
    "{commentsControl ?? null}",
    "{!narrow && !embed && onToggleHistory !== undefined ? (",
    'label="Publish"',
    'label="Share"',
  ];
  const positions = order.map((needle) => header.indexOf(needle));
  for (const position of positions) assert.ok(position >= 0);
  assert.deepEqual(
    [...positions].sort((a, b) => a - b),
    positions,
  );
  const full = HEADER.slice(HEADER.indexOf("export function DocHeader({"));
  assert.match(full, /const canShare = canEdit && !embed && \(role === "owner" \|\| role === "editor"\)/);
  assert.match(
    full,
    /const canPublish = canEdit && !embed && onPublish !== undefined && \(role === "owner" \|\| role === "editor"\)/,
  );
  assert.match(full, /const shareBlocked = localPermissionLost \? "Read-only access" : undefined/);
  assert.match(full, /disabledReason=\{shareBlocked\}/);
  assert.match(full, /!narrow && canShare/);
  assert.match(full, /narrow && canShare/);
});

test("comments and suggestions use icon buttons with counters and keep their accessible names", () => {
  const comments = read("../apps/dashboard/src/doc/doc-comments.tsx");
  const suggestions = read("../apps/dashboard/src/doc/doc-suggestions.tsx");
  assert.match(comments, /label=\{visible \? "Hide comments" : "Show comments"\}/);
  assert.match(comments, /icon="chat"/);
  assert.match(comments, /text=\{openCount > 0 \? String\(openCount\) : undefined\}/);
  assert.match(comments, /label="New comment"/);
  assert.match(comments, /const PANEL_ID = "doc-comments-panel";/);
  assert.match(comments, /aria-controls=\{PANEL_ID\}/);
  assert.match(suggestions, /label=\{open \? "Hide suggestions" : "Show suggestions"\}/);
  assert.match(suggestions, /icon="suggest"/);
  assert.match(suggestions, /text=\{openCount > 0 \? String\(openCount\) : undefined\}/);
  assert.match(PAGE, /<DocComments[\s\S]*<DocSuggestions/);
});

test("presence renders as header avatars plus a floating agent pill without pushing content", () => {
  const presence = read("../apps/dashboard/src/doc/doc-presence-ui.tsx");
  assert.equal(presence.includes('className="doc-presence-bar"'), false);
  assert.match(presence, /className="doc-presence-layer"/);
  assert.match(
    presence,
    /data-testid="doc-presence-people"[\s\S]*className="doc-presence-group sr-only"|className="doc-presence-group sr-only"[\s\S]*data-testid="doc-presence-people"/,
  );
  assert.match(presence, /doc-presence-group doc-agent-pill/);
  assert.match(presence, /data-testid="doc-presence-follow"/);
  assert.match(presence, /"Stop following" : "Follow"/);
  assert.match(PAGE, /useDocPeoplePresence\(/);
  assert.match(PAGE, /people=\{canEdit && !embed && !localPermissionLost \? headerPeople : undefined\}/);
  assert.match(HEADER, /<ArtifactPeople people=\{people\} \/>/);
  assert.match(CSS, /\.doc-presence-layer \{\s*position: static;/);
  assert.match(
    CSS,
    /\.doc-agent-pill \{[\s\S]*position: absolute;[\s\S]*bottom: 16px;[\s\S]*transform: translateX\(-50%\);/,
  );
  assert.match(CSS, /@media \(max-width: 680px\) \{[\s\S]*\.doc-agent-pill \{[\s\S]*bottom: 72px;/);
});

test("mobile keeps the mode selector beside the toolbar and the menu beside the auto-sized title", () => {
  assert.match(MODE, /compact = false/);
  assert.match(MODE, /doc-mode-selector is-compact/);
  assert.match(MODE, /\{compact \? null : <span>\{MODE_LABEL\[mode\]\}<\/span>\}/);
  assert.match(PAGE, /\{compact \? \([\s\S]*<DocModeSelector[\s\S]*compact/);
  for (const source of UI_PARTS) assert.equal(source.includes('label="Document menu"'), false);
  const titleRow = HEADER.slice(
    HEADER.indexOf('<div className="doc-title-row'),
    HEADER.indexOf("</DropdownMenu>\n      </div>"),
  );
  assert.match(titleRow, /label=\{`Menu: \$\{title\}`\}/);
  assert.match(titleRow, /narrow && compactMenu !== undefined/);
  assert.match(CSS, /\.doc-mode-selector\.is-compact \{[\s\S]*flex: none;/);
  assert.match(
    CSS,
    /@media \(max-width: 900px\) \{[\s\S]*\.doc-toolbar-row \{[\s\S]*gap: 8px;[\s\S]*\.doc-toolbar-pill \{[\s\S]*flex: 1 1 auto;[\s\S]*min-width: 0;/,
  );
  assert.match(CSS, /@media \(max-width: 900px\) \{[\s\S]*\.doc-title-row \{[\s\S]*flex: 1 1 auto;/);
});

test("the resting page has no pink tint and keeps the document centred", () => {
  assert.match(CSS, /\.doc-editor-scroller \{\s*background-image: none;\s*\}/);
  assert.match(PAGE, /className="doc-stage relative mx-auto my-8 w-full max-w-\[840px\] px-4 sm:px-\[72px\]"/);
  assert.match(HEADER, /doc-shell-header relative z-20 flex h-\[52px\][^"]*border-b border-line bg-bg/);
});

test("the table grid, 400px panel, permission copy, image bar and new copy are wired", () => {
  assert.match(DIALOGS, /aria-label="Table size grid"/);
  assert.match(DIALOGS, /aria-label=\{`\$\{rowNumber\} rows, \$\{columnNumber\} columns`\}/);
  assert.match(DIALOGS, /doc-table-grid-status/);
  assert.match(CSS, /\.doc-table-panel \{[\s\S]*top: 104px;[\s\S]*width: min\(400px, calc\(100vw - 32px\)\);/);
  assert.match(PAGE, /const copyLocalChanges = \(\): void =>/);
  assert.match(PAGE, /renderDocPlainText\(localStateRef\.current, \{ tabId \}\)/);
  assert.match(PAGE, /Your edit permission changed\. What you had not saved is kept on this device\./);
  assert.match(PAGE, /Copy my changes/);
  const image = read("../apps/dashboard/src/doc/doc-image-bar.tsx");
  assert.match(image, /className="doc-image-bar"/);
  assert.match(image, /label="Image alignment"/);
  assert.match(image, /label=\{`Align image \$\{alignment\}`\}/);
  assert.match(image, /label="Image details"/);
  assert.match(image, /label="Replace image"/);
  assert.match(image, /label="Comment on image"/);
  assert.match(image, /label="Remove image"/);
  assert.match(image, /label="More image actions"/);
  assert.match(image, /aria-label="Image alt text"/);
  assert.match(image, /placeholder="Describe the image"/);
  assert.match(PAGE, /onAlign=\{\(alignment\) => applyAlignment\(alignment, false\)\}/);
  const linkPanel = docFile("doc-link-panel.tsx");
  assert.match(linkPanel, /placeholder="Paste or type a URL"/);
  assert.match(linkPanel, /aria-label="Apply link"/);
  assert.match(linkPanel, /label="Link editor"/);
  assert.match(linkPanel, /id="doc-link-url"/);
  assert.match(PAGE, /<DocLinkPanel/);
  const comments = read("../apps/dashboard/src/doc/doc-comments.tsx");
  assert.match(comments, /<CommentsPanel/);
  assert.match(comments, /Select something to comment on\./);
});

test("mobile gives the text a 20px margin, keeps the dock in a reserved strip and shows contextual gutter actions", () => {
  assert.match(CSS, /@media \(max-width: 680px\) \{[\s\S]*\.doc-stage \{[\s\S]*padding: 14px 20px 96px;/);
  assert.match(CSS, /@media \(max-width: 680px\) \{[\s\S]*\.doc-editor-workspace \{[\s\S]*padding-bottom: 60px;/);
  assert.match(
    CSS,
    /@media \(max-width: 680px\) \{[\s\S]*\.doc-gutter \{[\s\S]*position: fixed;[\s\S]*top: auto !important;[\s\S]*bottom: 12px;/,
  );
  assert.match(CSS, /@media \(max-width: 680px\) \{[\s\S]*\.doc-tabs-dock \{[\s\S]*bottom: 12px;/);
  assert.match(CSS, /@media \(max-width: 680px\) \{[\s\S]*\.doc-outline-open \{[\s\S]*bottom: 12px;/);
  assert.match(
    PAGE,
    /const gutterBlockId = hoverBlockId \?\? activeBlockId \?\? \(touchInput \? firstBlockId : null\);/,
  );
  assert.match(PAGE, /aria-label="Insert block below"/);
  assert.match(PAGE, /aria-label=\{`Block actions: \$\{gutterLabel\}`\}/);
});

test("tablet folds the outline by default when fewer than 200px stay free on the left", () => {
  assert.match(
    CHROME,
    /export const outlineOpenByDefault = \(viewportWidth: number\): boolean => viewportWidth >= 1280;/,
  );
  assert.match(PAGE, /outlineOpenByDefault\(typeof window === "undefined" \? 1440 : window\.innerWidth\)/);
  assert.match(PAGE, /aria-label="Show outline"/);
  assert.equal((1280 - 840) / 2 - 20 >= 200, true);
  assert.equal((1024 - 840) / 2 - 20 >= 200, false);
});

test("the mobile title menu does not repeat comments and suggestions controls", () => {
  assert.equal(PAGE.includes("compactMenu={"), false);
  assert.match(HEADER, /narrow && compactMenu !== undefined/);
  assert.match(PAGE, /<DocComments[\s\S]*<DocSuggestions/);
  const comments = read("../apps/dashboard/src/doc/doc-comments.tsx");
  assert.match(comments, /label=\{visible \? "Hide comments" : "Show comments"\}/);
});

test("desktop rhythm, panels and inventory copy follow the design", () => {
  assert.match(CSS, /\.doc-stage \{[\s\S]*margin-top: 0;[\s\S]*padding-top: 22px;[\s\S]*padding-bottom: 120px;/);
  assert.match(
    CSS,
    /\[data-doc-suggestions\],\s*\[data-doc-history\] \{[\s\S]*top: 104px;[\s\S]*width: min\(380px, 100vw\);/,
  );
  const share = read("../apps/dashboard/src/share/share-content.tsx");
  assert.match(share, /Turn off this link\? It stops working right away for everyone who has it\./);
  assert.match(share, /Renew this link\? The current address stops working for everyone who has it\./);
  assert.match(
    share,
    /Add tabs to this link\? Adding \{widenConfirm\.added\.map\(tabNameOf\)\.join\(", "\)\} grants access to/,
  );
  assert.match(share, /Sharing could not be loaded\. \{shares\.detail\}/);
  const history = read("../apps/dashboard/src/doc/doc-history-panel.tsx");
  assert.match(history, /Use at most 120 characters\./);
  assert.match(HEADER, /The PDF could not be created\./);
  assert.match(HEADER, /label: "Try again"/);
});

test("the mobile toolbar scrolls with accessible controls and keeps every action", () => {
  assert.match(TOOLBAR, /className="doc-toolbar doc-toolbar-pill"/);
  assert.match(TOOLBAR, /className="doc-toolbar-scroll"/);
  assert.match(TOOLBAR, /aria-label="Show earlier formatting"/);
  assert.match(TOOLBAR, /aria-label="Show more formatting"/);
  assert.match(TOOLBAR, /scrollBy\(\{ left: direction \* amount, behavior: reduced \? "auto" : "smooth" \}\)/);
  assert.match(TOOLBAR, /keepToolbarControlVisible/);
  assert.match(TOOLBAR, /onFocus=\{keepToolbarControlVisible\}/);
  assert.match(TOOLBAR, /new ResizeObserver\(onChange\)/);
  assert.match(TOOLBAR, /new MutationObserver\(onChange\)/);
  assert.match(CSS, /\.doc-toolbar\.doc-toolbar-pill \{[\s\S]*overflow: visible;/);
  assert.match(CSS, /\.doc-toolbar-scroll \{[\s\S]*overflow-x: auto;[\s\S]*scrollbar-width: none;/);
  assert.match(CSS, /\.doc-toolbar-pill \.doc-toolbar-nav \{[\s\S]*cursor: pointer;/);
  for (const label of [
    'label="Undo"',
    'label="Redo"',
    'label="Text style"',
    'label="Bold"',
    'label="Italic"',
    'label="Underline"',
    'label="More text formatting"',
    'label="Alignment"',
    'label="Lists and indentation"',
    "<DocInsertMenu",
  ]) {
    assert.ok(TOOLBAR.includes(label), `toolbar keeps ${label}`);
  }
});

test("the outline follows the live width threshold unless the reader chose explicitly", () => {
  assert.match(PAGE, /const outlineExplicitRef = useRef\(false\);/);
  assert.match(PAGE, /window\.matchMedia\("\(min-width: 1280px\)"\)/);
  assert.match(PAGE, /if \(outlineExplicitRef\.current\) return;\s*setOutlineOpen\(event\.matches\);/);
  assert.match(PAGE, /const closeOutline = useCallback\(\(\): void => \{\s*outlineExplicitRef\.current = true;/);
  assert.match(PAGE, /const openOutline = useCallback\(\(\): void => \{\s*outlineExplicitRef\.current = true;/);
  assert.match(PAGE, /onClick=\{openOutline\}/);
});

test("the mobile agent pill reserves its own strip instead of covering the document", () => {
  const presence = read("../apps/dashboard/src/doc/doc-presence-ui.tsx");
  assert.match(presence, /onVisibleChange\?\.\(pillVisible\)/);
  assert.match(presence, /onVisibleChange\?\.\(false\)/);
  assert.match(PAGE, /const \[agentPillVisible, setAgentPillVisible\] = useState\(false\)/);
  assert.match(PAGE, /onVisibleChange=\{setAgentPillVisible\}/);
  assert.match(PAGE, /doc-agent-active/);
  assert.match(CSS, /\.doc-editor-shell\.doc-agent-active \.doc-editor-workspace \{[\s\S]*padding-bottom: 116px;/);
  assert.match(CSS, /\.doc-editor-shell\.doc-agent-active \.doc-agent-pill \{[\s\S]*bottom: 68px;/);
});

test("notices and block errors stay friendly and the remaining inventory copy is present", () => {
  for (const exposure of [
    "could not be applied (${",
    "cannot be represented in the structured document (${",
    "The section could not be moved (${",
    "The table could not be pasted (${",
    "Protection could not be updated (${",
    "The image could not be inserted (${",
    "Publish failed (${",
  ]) {
    assert.equal(PAGE.includes(exposure), false, `page must not expose ${exposure}`);
  }
  assert.equal(PAGE.includes("(${reason})"), false);
  assert.match(PAGE, /unknown_column: "The formula references an unknown column\."/);
  assert.match(PAGE, /selection_missing: "Select another cell first\."/);
  assert.match(PAGE, /return messages\[reason\] \?\? "The change could not be applied\.";/);
  const image = read("../apps/dashboard/src/doc/doc-image-ui.tsx");
  assert.equal(image.includes("Image upload failed (${"), false);
  assert.equal(image.includes("could not be saved (${"), false);
  assert.match(image, /That image could not be used\. Try PNG, JPEG, WebP or GIF\./);
  const history = read("../apps/dashboard/src/doc/doc-history-panel.tsx");
  assert.equal(history.includes("Could not restore that version (${code})"), false);
  assert.match(history, /return "Could not restore that version\.";/);
  const share = read("../apps/dashboard/src/share/share-content.tsx");
  assert.match(share, /Only people you invite can open it\./);
  const specialized = read("../apps/dashboard/src/doc/doc-specialized-ui.ts");
  assert.equal(specialized.includes("Math error (${"), false);
  assert.match(specialized, /This formula is not complete\./);
  assert.match(specialized, /on line \$\{rendered\.error\.line\}, column \$\{rendered\.error\.column\}/);
  assert.match(specialized, /`This diagram has an error\$\{position\}\.`/);
});
