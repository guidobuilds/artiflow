import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

import { artifactControlsOf, type ArtifactControlsInput } from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";

import { versionTimeLabel } from "../apps/dashboard/src/revisions/version-groups.ts";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const server = await createServer({
  configFile,
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});

let barModule: Record<string, unknown>;
let navModule: Record<string, unknown>;
let suggestionsModule: Record<string, unknown>;
let selectionModule: Record<string, unknown>;
let statesModule: Record<string, unknown>;
let emptyModule: Record<string, unknown>;
let pillModule: Record<string, unknown>;
let tooltipModule: Record<string, unknown>;
let widgetModule: Record<string, unknown>;
try {
  barModule = await server.ssrLoadModule("/src/components/editor/document-bar.tsx");
  navModule = await server.ssrLoadModule("/src/components/chrome/nav-dock.tsx");
  suggestionsModule = await server.ssrLoadModule("/src/components/editor/document-suggestions.tsx");
  selectionModule = await server.ssrLoadModule("/src/components/editor/selection-menu.tsx");
  statesModule = await server.ssrLoadModule("/src/components/editor/document-states.tsx");
  emptyModule = await server.ssrLoadModule("/src/components/chrome/artifact-empty.tsx");
  pillModule = await server.ssrLoadModule("/src/components/chrome/stage-pill.tsx");
  tooltipModule = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
  widgetModule = await server.ssrLoadModule("/src/components/editor/suggestion-widget.ts");
} catch (error) {
  await server.close();
  throw error;
}

after(async () => {
  await server.close();
});

const DocumentBar = barModule.DocumentBar as ComponentType<Record<string, unknown>>;
const NavDock = navModule.NavDock as ComponentType<Record<string, unknown>>;
const SuggestionCard = suggestionsModule.SuggestionCard as ComponentType<Record<string, unknown>>;
const suggestionWidget = widgetModule.suggestionWidget as (
  overlay: Record<string, unknown>,
  proposed: string,
) => () => unknown;
const SelectionMenu = selectionModule.SelectionMenu as ComponentType<Record<string, unknown>>;
const DocumentEmptyPlaceholder = statesModule.DocumentEmptyPlaceholder as ComponentType<Record<string, unknown>>;
const ArtifactEmpty = emptyModule.ArtifactEmpty as ComponentType<Record<string, unknown>>;
const DocumentLoadingColumn = statesModule.DocumentLoadingColumn as ComponentType<Record<string, unknown>>;
const StagePill = pillModule.StagePill as ComponentType<Record<string, unknown>>;
const TooltipProvider = tooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;

const withProvider = (node: ReactNode) => renderToStaticMarkup(createElement(TooltipProvider, null, node));

const controlsFor = (
  access: ArtifactAccess,
  phase: ArtifactControlsInput["phase"],
  patch: Partial<ArtifactControlsInput> = {},
) =>
  artifactControlsOf({
    access,
    artifact: "markdown",
    entry: "app",
    phase,
    playing: false,
    agentWorking: false,
    step: null,
    fixedWidth: false,
    ...patch,
  });

const barMarkup = (
  access: ArtifactAccess,
  phase: ArtifactControlsInput["phase"],
  patch: Record<string, unknown> = {},
) =>
  withProvider(
    createElement(DocumentBar, {
      editor: null,
      controls: controlsFor(access, phase),
      blockLabel: "Text",
      active: {},
      suggestionsOpen: false,
      suggestionCount: 0,
      hasSelection: true,
      editRefused: false,
      onToggleSuggestions: () => {},
      onComment: () => {},
      ...patch,
    }),
  );

const hasLabel = (html: string, label: string) => html.includes(`aria-label="${label}"`);

test("the bar renders the right tools for owner, editor, commenter and viewer in every phase", () => {
  const editable = ["owner", "editor"] as const;
  const phases = ["ready", "old-version", "empty", "loading"] as const;
  for (const access of editable) {
    for (const phase of phases) {
      const html = barMarkup(access, phase);
      assert.match(html, /role="toolbar"/);
      assert.match(html, /aria-label="Tools"/);
      for (const label of [
        "Undo",
        "Redo",
        "Text style",
        "Bold",
        "Italic",
        "Strikethrough",
        "Code",
        "Bullet list",
        "Numbered list",
        "Task list",
        "Link",
        "Image",
        "Table",
        "Suggestions",
        "Add comment",
      ])
        assert.equal(hasLabel(html, label), true, `${access}/${phase} renders ${label}`);
      const blocked = phase !== "ready" && phase !== "empty";
      assert.equal(
        /aria-label="Bold"[^>]*aria-disabled="true"|aria-disabled="true"[^>]*aria-label="Bold"/.test(html),
        blocked,
        `${access}/${phase} keeps the edit buttons ${blocked ? "grey" : "enabled"}`,
      );
      assert.equal(/\sdisabled(?:\s|=|>)/.test(html), false, "grey buttons keep aria-disabled, not disabled");
    }
  }
  for (const phase of phases) {
    const commenter = barMarkup("commenter", phase);
    assert.equal(hasLabel(commenter, "Suggestions"), true, `commenter/${phase} sees Suggestions`);
    assert.equal(hasLabel(commenter, "Add comment"), true, `commenter/${phase} sees Add comment`);
    for (const label of ["Undo", "Redo", "Text style", "Bold", "Table", "Link"])
      assert.equal(hasLabel(commenter, label), false, `commenter/${phase} never sees ${label}`);
    const viewer = barMarkup("reader", phase);
    assert.equal(hasLabel(viewer, "Suggestions"), true, `viewer/${phase} sees Suggestions`);
    for (const label of ["Add comment", "Undo", "Bold", "Text style"])
      assert.equal(hasLabel(viewer, label), false, `viewer/${phase} never sees ${label}`);
  }
});

test("the bar shows the open suggestion count and the Text style button names the block", () => {
  const html = barMarkup("owner", "ready", {
    blockLabel: "Heading 1",
    suggestionsOpen: true,
    suggestionCount: 2,
  });
  assert.match(html, />Heading 1</);
  assert.match(
    html,
    /aria-label="Suggestions"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*aria-label="Suggestions"/,
  );
  assert.match(html, />2</);
  const paragraph = barMarkup("owner", "ready");
  assert.match(paragraph, />Text</);
  assert.equal(/>Heading 1</.test(paragraph), false);
});

test("the reading tools show only Add comment for the roles that can comment and none for a viewer", () => {
  for (const role of ["owner", "editor", "commenter"] as const) {
    const html = barMarkup(role, "ready", {
      controls: controlsFor(role, "ready", { playing: true }),
    });
    assert.match(html, /role="toolbar"/);
    assert.match(html, /aria-label="Tools"/);
    assert.equal(hasLabel(html, "Add comment"), true, `${role} sees Add comment`);
    for (const label of ["Suggestions", "Undo", "Redo", "Text style", "Bold", "Table", "Link"])
      assert.equal(hasLabel(html, label), false, `${role} sees no ${label}`);
    const button = /<button[^>]*aria-label="Add comment"[^>]*>/.exec(html)?.[0] ?? "";
    assert.match(button, /h-9/);
    assert.match(button, /min-w-9/);
    assert.equal(button.includes("h-12"), false, "the button keeps its 36 px float size");
    assert.match(html, /p-\[5px\]/, "the float adds 5 px of padding per side");
    assert.match(html, /border-line-strong/, "the float adds its 1 px border per side");
  }
  const viewer = barMarkup("reader", "ready", {
    controls: controlsFor("reader", "ready", { playing: true }),
  });
  assert.equal(viewer, "", "a viewer gets no tools bar while reading");
  const old = barMarkup("owner", "old-version", {
    controls: controlsFor("owner", "old-version", { playing: true }),
  });
  assert.match(old, /aria-label="Add comment"[^>]*aria-disabled="true"/);
});

test("the tab dock renders the shared button, the list and its rows with and without changes", () => {
  const items = [
    { id: "main", name: "Main", icon: "doc" },
    { id: "notes", name: "Notes", icon: "doc" },
  ];
  const render = (patch: Record<string, unknown>) =>
    withProvider(
      createElement(NavDock, {
        buttonLabel: "Tabs",
        buttonIcon: "doc",
        label: "Document tabs",
        items,
        activeId: "notes",
        open: true,
        onOpenChange: () => {},
        onSelect: () => {},
        ...patch,
      }),
    );
  const editable = render({
    onRename: () => {},
    onMove: () => {},
    onDelete: () => {},
    createLabel: "Add tab",
    onCreate: () => {},
  });
  assert.equal(hasLabel(editable, "Tabs"), true);
  assert.match(editable, /aria-expanded="true"/);
  assert.match(editable, /aria-controls="/);
  assert.match(editable, /aria-pressed="true"/);
  assert.match(editable, /role="listbox"\s+aria-label="Document tabs"/);
  assert.equal((editable.match(/role="option"/g) ?? []).length, 2);
  assert.match(editable, /aria-current="page"/);
  assert.match(editable, /data-page-id="notes"/);
  assert.match(editable, /aria-label="Actions for Notes"/);
  assert.match(editable, />Add tab</);
  const readOnly = render({ readOnly: true });
  assert.equal(hasLabel(readOnly, "Actions for Notes"), false, "a reader cannot reorganise tabs");
  assert.equal(readOnly.includes(">Add tab<"), false, "a reader cannot add tabs");
  assert.equal(hasLabel(readOnly, "Tabs"), true, "a reader still opens the list");
  const closed = render({ open: false });
  assert.equal(closed.includes('role="listbox"'), false, "the list only exists while open");
  assert.match(closed, /aria-expanded="false"/);
});

const entry = {
  suggestionId: "sg_1",
  asOf: "2026-01-01T00:00:00.000Z",
  authorKind: "agent",
  authorLabel: "Agent",
  createdAt: "2026-01-01T00:00:00.000Z",
  blockId: "b_1",
  op: "replace_block",
  opLabel: "Replace",
  markdown: "Nuevo texto",
  line: 4,
};

const cardMarkup = (decide: unknown, withdrawable: boolean) =>
  withProvider(
    createElement(SuggestionCard, {
      entries: [entry],
      decide,
      withdrawable,
      onDecide: () => {},
    }),
  );

test("a suggestion card shows its decisions only for the roles that can decide", () => {
  const enabled = { kind: "enabled" } as const;
  const owner = cardMarkup(enabled, true);
  assert.match(owner, /Agent/);
  assert.equal(
    owner.includes(versionTimeLabel(entry.createdAt)),
    true,
    "the card dates the suggestion the way the version cards do",
  );
  assert.match(owner, /Replace/);
  assert.match(owner, /line 4/);
  assert.match(owner, /Nuevo texto/);
  for (const label of ["Withdraw suggestion", "Reject suggestion", "Accept suggestion"])
    assert.equal(hasLabel(owner, label), true, `the owner sees ${label}`);
  const editor = cardMarkup(enabled, false);
  assert.equal(hasLabel(editor, "Withdraw suggestion"), false, "someone else's suggestion cannot be withdrawn");
  assert.equal(hasLabel(editor, "Reject suggestion"), true);
  assert.equal(hasLabel(editor, "Accept suggestion"), true);
  for (const access of ["commenter", "reader"] as const) {
    const role = cardMarkup(controlsFor(access, "ready").decideSuggestion, true);
    assert.equal(role.includes("Agent"), true, `${access} still reads the card`);
    for (const label of ["Withdraw suggestion", "Reject suggestion", "Accept suggestion"])
      assert.equal(hasLabel(role, label), false, `${access} sees no ${label}`);
  }
  const blocked = cardMarkup({ kind: "blocked", reason: "One moment" }, false);
  assert.match(blocked, /aria-disabled="true"/);
  const oldVersion = cardMarkup(controlsFor("owner", "old-version").decideSuggestion, false);
  assert.match(oldVersion, /aria-disabled="true"/);
});

test("a suggestion card written today is dated with the version cards' Today format", () => {
  const now = new Date();
  const html = withProvider(
    createElement(SuggestionCard, {
      entries: [{ ...entry, createdAt: now.toISOString() }],
      decide: { kind: "enabled" } as const,
      withdrawable: false,
      onDecide: () => {},
    }),
  );
  assert.match(html, /Today, \d{2}:\d{2}/);
});

test("the selection menu renders the editor tools and the lone comment action for commenters", () => {
  const editorMarkup = withProvider(
    createElement(SelectionMenu, {
      editor: {},
      active: null,
      canComment: true,
      canFormat: true,
      onComment: () => {},
    }),
  );
  assert.match(editorMarkup, /role="toolbar"/);
  assert.match(editorMarkup, /aria-label="Selection actions"/);
  for (const label of ["Bold", "Italic", "Strikethrough", "Code", "Link", "Comment on this"])
    assert.equal(hasLabel(editorMarkup, label), true, `the editor sees ${label}`);
  assert.equal(hasLabel(editorMarkup, "Comment"), false, "the word Comment disappears");
  assert.equal(/>Comment</.test(editorMarkup), false, "the button is icon only");
  assert.match(editorMarkup, /gap-px rounded-\[11px\] border border-line-strong bg-bg-raised p-1 shadow-bar/);
  assert.match(editorMarkup, /class="[^"]*w-px[^"]*"/);
  const commenterMarkup = withProvider(
    createElement(SelectionMenu, {
      editor: {},
      active: null,
      canComment: true,
      canFormat: false,
      onComment: () => {},
    }),
  );
  assert.equal(hasLabel(commenterMarkup, "Comment on this"), true);
  for (const label of ["Bold", "Italic", "Strikethrough", "Code", "Link"])
    assert.equal(hasLabel(commenterMarkup, label), false, `the commenter sees no ${label}`);
  assert.equal(commenterMarkup.includes("w-px"), false, "no separator without formatting");
  assert.equal(
    withProvider(
      createElement(SelectionMenu, {
        editor: {},
        active: null,
        canComment: false,
        canFormat: false,
        onComment: () => {},
      }),
    ),
    "",
    "a viewer does not see the selection menu",
  );
});

test("the two empty states and the loading column render their copy and attributes", () => {
  const editable = withProvider(createElement(DocumentEmptyPlaceholder, {}));
  assert.match(editable, /aria-hidden="true"/);
  assert.match(editable, /<h1>Untitled<\/h1>/);
  assert.match(editable, /Start writing, or ask your agent\./);
  assert.match(editable, /doc-empty-placeholder/);
  const readOnly = withProvider(
    createElement(ArtifactEmpty, {
      title: "Nothing here yet",
      text: "It shows up here as soon as someone adds it.",
    }),
  );
  assert.match(readOnly, /Nothing here yet/);
  assert.match(readOnly, /It shows up here as soon as someone adds it\./);
  assert.equal(readOnly.includes("Untitled"), false);
  assert.equal(readOnly.includes("aria-hidden"), false);
  const editablePage = withProvider(
    createElement(ArtifactEmpty, { title: "Nothing here yet", text: "Or ask your agent to make it." }),
  );
  assert.match(editablePage, />Nothing here yet</);
  assert.match(editablePage, /Or ask your agent to make it\./);
  assert.equal(editablePage.includes("It shows up here as soon as someone adds it."), false);
  const loading = withProvider(createElement(DocumentLoadingColumn, {}));
  assert.match(loading, /aria-busy="true"/);
  assert.match(loading, /class="sr-only">\s*Loading document…\s*<\/p>/);
  assert.equal((loading.match(/doc-skeleton/g) ?? []).length, 6);
  for (const width of ["w-[60%]", "w-[95%]", "w-[88%]", "w-[46%]", "w-[91%]", "w-[72%]"])
    assert.equal(loading.includes(width), true, `the skeleton draws ${width}`);
  assert.match(loading, /h-\[38px\]/);
});

test("the stage pill is a status with a dot", () => {
  const html = renderToStaticMarkup(createElement(StagePill, {}));
  assert.match(html, /role="status"/);
  assert.match(html, /Agent is working/);
  assert.match(html, /rounded-\[99px\]/);
  assert.match(html, /size-2 rounded-full bg-accent/);
});

class WidgetElement {
  tagName: string;
  className = "";
  dataset: Record<string, string> = {};
  contentEditable = "";
  textContent = "";
  children: WidgetElement[] = [];
  constructor(tagName: string) {
    this.tagName = tagName;
  }
  append(...nodes: WidgetElement[]): void {
    this.children.push(...nodes);
  }
}

test("the proposal renders as a bare ins with no label and no id in its text", () => {
  const key = globalThis as { document?: unknown };
  const previous = key.document;
  const created: WidgetElement[] = [];
  key.document = {
    createElement: (tag: string) => {
      const element = new WidgetElement(tag);
      created.push(element);
      return element;
    },
  };
  try {
    const overlay = {
      kind: "replace",
      suggestionId: "sg_7",
      op: "replace_block",
      current: "Step two.",
      proposed: "Step two, rewritten.",
      placement: "after",
    };
    const element = suggestionWidget(overlay, "Step two, rewritten.")() as WidgetElement;
    assert.equal(element.tagName, "ins", "the proposal is an ins element");
    assert.equal(element.className, "af-suggest-ins");
    assert.equal(element.dataset.suggestionId, "sg_7", "the id stays on the element");
    assert.equal(element.contentEditable, "false");
    assert.equal(element.textContent, "Step two, rewritten.");
    assert.equal(element.textContent.includes("Suggested"), false, "the label is gone");
    assert.equal(element.textContent.includes("sg_7"), false, "the id is never written as text");
    assert.deepEqual(element.children, [], "no label, no body wrapper");
    assert.equal(created.length, 1, "the widget builds one element and nothing else");
  } finally {
    if (previous === undefined) delete key.document;
    else key.document = previous;
  }
});
