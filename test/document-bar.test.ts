import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  artifactControlsOf,
  type ArtifactControls,
  type ArtifactControlsInput,
} from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";

import {
  ONE_MOMENT_REASON,
  SELECT_TEXT_REASON,
  documentBarItems,
  type DocumentBarItem,
} from "../apps/dashboard/src/components/editor/document-bar-items.ts";
import { pageZoomBarItems, type PageZoomBarItem } from "../apps/dashboard/src/components/chrome/page-zoom-bar-items.ts";
import { PAGE_ZOOM_MAX, PAGE_ZOOM_MIN } from "../apps/dashboard/src/document-page.ts";
import { blockTypes, documentIsEmpty } from "../apps/dashboard/src/editor-markdown.ts";
import { Editor } from "@tiptap/core";
import { markdown, markdownExtensions } from "@artiflow/domain/markdown-doc";

const roles: readonly ArtifactAccess[] = ["owner", "editor", "commenter", "reader"];

const controlsFor = (
  access: ArtifactAccess,
  phase: ArtifactControlsInput["phase"],
  patch: Partial<ArtifactControlsInput> = {},
): ArtifactControls =>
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

const itemsFor = (
  controls: ArtifactControls,
  patch: Partial<Parameters<typeof documentBarItems>[0]> = {},
): readonly DocumentBarItem[] =>
  documentBarItems({
    controls,
    blockLabel: "Text",
    active: {},
    suggestionsOpen: false,
    suggestionCount: 0,
    hasSelection: true,
    editRefused: false,
    ...patch,
  });

const ids = (items: readonly DocumentBarItem[]): string[] => items.map((item) => item.id);

const assertCleanSeparators = (items: readonly DocumentBarItem[], label: string) => {
  assert.equal(items.length > 0, true, `${label} shows something`);
  assert.notEqual(items[0]?.type, "separator", `${label} starts with an action`);
  assert.notEqual(items[items.length - 1]?.type, "separator", `${label} ends with an action`);
  items.forEach((item, index) => {
    if (item.type !== "separator") return;
    assert.notEqual(items[index - 1]?.type, "separator", `${label} has no doubled separator`);
    assert.notEqual(items[index + 1]?.type, "separator", `${label} has no trailing separator run`);
  });
  assert.equal(
    items.some((item) => item.type === "action" && item.control.kind === "absent"),
    false,
    `${label} never keeps an absent action`,
  );
};

const actionOf = (items: readonly DocumentBarItem[], id: string) => {
  const item = items.find((candidate) => candidate.id === id);
  assert.ok(item !== undefined && item.type === "action", `item ${id} is rendered`);
  return item;
};

test("the bar list per role and phase keeps no loose separators", () => {
  const ready = ["undo", "redo"];
  for (const role of roles) {
    for (const phase of ["ready", "empty", "old-version", "loading"] as const) {
      const controls = controlsFor(role, phase);
      const items = itemsFor(controls, { hasSelection: true });
      assertCleanSeparators(items, `${role}/${phase}`);
      if (role === "reader") {
        assert.deepEqual(ids(items), ["suggestions"], `${role}/${phase} shows only Suggestions`);
        continue;
      }
      if (role === "commenter") {
        assert.deepEqual(ids(items), ["suggestions", "comment"], `${role}/${phase} shows Suggestions and Add comment`);
        continue;
      }
      assert.deepEqual(ids(items).slice(0, 2), ready);
      assert.deepEqual(
        ids(items).filter((id) => !id.startsWith("separator")),
        [
          "undo",
          "redo",
          "text-style",
          "bold",
          "italic",
          "strike",
          "code",
          "bullet-list",
          "numbered-list",
          "task-list",
          "link",
          "image",
          "table",
          "suggestions",
          "comment",
        ],
        `${role}/${phase} keeps every bar action in order`,
      );
    }
  }
});

test("while playing the bar keeps only Add comment for the roles that can comment and none for a viewer", () => {
  for (const role of ["owner", "editor", "commenter"] as const) {
    const items = itemsFor(controlsFor(role, "ready", { playing: true }));
    assert.deepEqual(ids(items), ["comment"], `${role} sees only Add comment`);
    const comment = actionOf(items, "comment");
    assert.deepEqual(comment.type === "action" ? comment.control : null, { kind: "enabled" });
    assert.equal(comment.type === "action" ? comment.value.label : "", "Add comment");
    assert.equal(comment.type === "action" ? comment.value.shortcut : "", "C");
  }
  assert.deepEqual(itemsFor(controlsFor("reader", "ready", { playing: true })), [], "a viewer gets no bar");
  const old = itemsFor(controlsFor("owner", "old-version", { playing: true }));
  assert.deepEqual(ids(old), ["comment"]);
  assert.deepEqual(actionOf(old, "comment").type === "action" ? actionOf(old, "comment").control : null, {
    kind: "blocked",
    reason: "Go back to the current version to comment",
  });
});

test("the bar names the shortcuts and the Text style button follows the block", async () => {
  const items = itemsFor(controlsFor("owner", "ready"), { blockLabel: "Heading 1" });
  const labels = Object.fromEntries(
    items.filter((item) => item.type === "action").map((item) => [item.id, item.type === "action" ? item.value : null]),
  );
  assert.deepEqual(labels.undo, { label: "Undo", icon: "undo", shortcut: "⌘Z", pressed: undefined });
  assert.deepEqual(labels.redo, { label: "Redo", icon: "redo", shortcut: "⇧⌘Z", pressed: undefined });
  assert.equal(labels.bold?.shortcut, "⌘B");
  assert.equal(labels.italic?.shortcut, "⌘I");
  assert.equal(labels.link?.shortcut, "⌘K");
  assert.equal(labels.comment?.shortcut, "C");
  assert.equal(labels["text-style"]?.text, "Heading 1");
  assert.equal(labels["text-style"]?.chevron, true);
  const paragraph = actionOf(itemsFor(controlsFor("owner", "ready")), "text-style");
  assert.equal(paragraph.type === "action" ? paragraph.value.text : "", "Text");
  assert.deepEqual(
    blockTypes.map((entry) => entry.label),
    ["Text", "Heading 1", "Heading 2", "Heading 3", "Quote", "Code block"],
    "the button and the menu use the same word for a paragraph",
  );
  assert.equal("textStyleLabel" in (await import("../apps/dashboard/src/editor-markdown.ts")), false);
});

test("the pressed formats follow the active map and Suggestions shows its open count", () => {
  const items = itemsFor(controlsFor("owner", "ready"), {
    active: { toggleBold: true, toggleBulletList: true, setLink: true, insertTable: true },
    suggestionsOpen: true,
    suggestionCount: 3,
  });
  const bold = actionOf(items, "bold");
  assert.equal(bold.type === "action" ? bold.value.pressed : false, true);
  const bullet = actionOf(items, "bullet-list");
  assert.equal(bullet.type === "action" ? bullet.value.pressed : false, true);
  const link = actionOf(items, "link");
  assert.equal(link.type === "action" ? link.value.pressed : false, true);
  const table = actionOf(items, "table");
  assert.equal(table.type === "action" ? table.value.pressed : false, true);
  const italic = actionOf(items, "italic");
  assert.equal(italic.type === "action" ? italic.value.pressed : false, false);
  const suggestions = actionOf(items, "suggestions");
  assert.equal(suggestions.type === "action" ? suggestions.value.text : "", "3");
  assert.equal(suggestions.type === "action" ? suggestions.value.pressed : false, true);
  const none = actionOf(itemsFor(controlsFor("owner", "ready"), { suggestionCount: 0 }), "suggestions");
  assert.equal(none.type === "action" ? none.value.text : "x", undefined, "the count hides when there is none");
});

test("the blocked reasons come from the control table and the moment of refusal", () => {
  const loading = itemsFor(controlsFor("owner", "loading"));
  for (const id of ["undo", "redo", "text-style", "bold", "italic", "strike", "code", "table", "link"]) {
    const item = actionOf(loading, id);
    assert.deepEqual(item.type === "action" ? item.control : null, {
      kind: "blocked",
      reason: "Still loading",
    });
  }
  assert.deepEqual(actionOf(loading, "comment").type === "action" ? actionOf(loading, "comment").control : null, {
    kind: "blocked",
    reason: "There’s nothing to comment on yet",
  });
  const old = itemsFor(controlsFor("owner", "old-version"));
  assert.deepEqual(actionOf(old, "bold").type === "action" ? actionOf(old, "bold").control : null, {
    kind: "blocked",
    reason: "You’re viewing an old version",
  });
  assert.deepEqual(actionOf(old, "comment").type === "action" ? actionOf(old, "comment").control : null, {
    kind: "blocked",
    reason: "Go back to the current version to comment",
  });
  const empty = itemsFor(controlsFor("owner", "empty"));
  assert.deepEqual(actionOf(empty, "bold").type === "action" ? actionOf(empty, "bold").control : null, {
    kind: "enabled",
  });
  assert.deepEqual(actionOf(empty, "comment").type === "action" ? actionOf(empty, "comment").control : null, {
    kind: "blocked",
    reason: "There’s nothing to comment on yet",
  });
  const noSelection = itemsFor(controlsFor("commenter", "ready"), { hasSelection: false });
  assert.deepEqual(
    actionOf(noSelection, "comment").type === "action" ? actionOf(noSelection, "comment").control : null,
    { kind: "blocked", reason: SELECT_TEXT_REASON },
  );
  const withSelection = itemsFor(controlsFor("commenter", "ready"), { hasSelection: true });
  assert.deepEqual(
    actionOf(withSelection, "comment").type === "action" ? actionOf(withSelection, "comment").control : null,
    { kind: "enabled" },
  );
  const refused = itemsFor(controlsFor("owner", "ready"), { editRefused: true });
  for (const id of ["undo", "redo", "text-style", "bold", "italic", "code", "link", "table"]) {
    assert.deepEqual(actionOf(refused, id).type === "action" ? actionOf(refused, id).control : null, {
      kind: "blocked",
      reason: ONE_MOMENT_REASON,
    });
  }
  assert.deepEqual(actionOf(refused, "comment").type === "action" ? actionOf(refused, "comment").control : null, {
    kind: "blocked",
    reason: ONE_MOMENT_REASON,
  });
  assert.deepEqual(
    actionOf(refused, "suggestions").type === "action" ? actionOf(refused, "suggestions").control : null,
    {
      kind: "enabled",
    },
  );
  assert.equal(ONE_MOMENT_REASON, "One moment");
  assert.equal(SELECT_TEXT_REASON, "Select some text first");
});

test("the document asks the control table with agentWorking false so an agent never greys the bar", () => {
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  assert.equal(
    (page.match(/agentWorking: false/g) ?? []).length >= 3,
    true,
    "every document control read keeps agents out",
  );
  assert.equal(page.includes("agentWorking: true"), false);
  const items = itemsFor(controlsFor("owner", "ready", { agentWorking: false }));
  for (const id of ["undo", "redo", "text-style", "bold", "link", "table"])
    assert.deepEqual(actionOf(items, id).type === "action" ? actionOf(items, id).control : null, { kind: "enabled" });
});

test("the zoom bar grays each step at its end and hides the steps with the panel open", () => {
  const idsOf = (items: readonly PageZoomBarItem[]) => items.map((item) => item.id);
  const enabled = { kind: "enabled" } as const;
  assert.deepEqual(idsOf(pageZoomBarItems({ zoom: 1, control: enabled, onlyPercentage: false })), [
    "zoom-out",
    "zoom-reset",
    "zoom-in",
    "zoom-fit",
  ]);
  assert.deepEqual(idsOf(pageZoomBarItems({ zoom: 1, control: enabled, onlyPercentage: true })), ["zoom-reset"]);
  const reset = pageZoomBarItems({ zoom: 1.2, control: enabled, onlyPercentage: true })[0];
  assert.deepEqual(reset?.type === "action" ? reset.value : null, { label: "Back to 100%", text: "120%" });
  const low = pageZoomBarItems({ zoom: PAGE_ZOOM_MIN, control: enabled, onlyPercentage: false });
  const lowOut = low.find((item) => item.id === "zoom-out");
  assert.deepEqual(lowOut?.type === "action" ? lowOut.control : null, {
    kind: "blocked",
    reason: "This is the smallest size",
  });
  const high = pageZoomBarItems({ zoom: PAGE_ZOOM_MAX, control: enabled, onlyPercentage: false });
  const highIn = high.find((item) => item.id === "zoom-in");
  assert.deepEqual(highIn?.type === "action" ? highIn.control : null, {
    kind: "blocked",
    reason: "This is the largest size",
  });
  const mid = pageZoomBarItems({ zoom: 1, control: enabled, onlyPercentage: false });
  assert.deepEqual(
    mid.find((item) => item.id === "zoom-out")?.type === "action" ? mid.find((item) => item.id === "zoom-out") : null,
    {
      type: "action",
      id: "zoom-out",
      control: enabled,
      value: { label: "Zoom out", icon: "minus", shortcut: "⌘−" },
    },
  );
  assert.deepEqual(pageZoomBarItems({ zoom: 1, control: { kind: "absent" }, onlyPercentage: false }), []);
});

test("a document is empty only when no block has text and no element sits without text", () => {
  const isEmpty = (source: string) => {
    const editor = new Editor({ element: null, extensions: markdownExtensions, content: markdown.parse(source) });
    try {
      return documentIsEmpty(editor.state.doc);
    } finally {
      editor.destroy();
    }
  };
  assert.equal(isEmpty(""), true);
  assert.equal(isEmpty("   "), true);
  assert.equal(isEmpty("Hello"), false);
  assert.equal(isEmpty("# Title"), false);
  assert.equal(isEmpty("![alt](https://example.test/media.png)"), false, "an image is content");
  assert.equal(isEmpty("---"), false, "a divider is content");
  assert.equal(isEmpty("| A | B |\n| --- | --- |\n| C | D |\n"), false, "a table is content");
  assert.equal(isEmpty("```ts\n```\n"), false, "an empty code block is still an element");
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  assert.match(page, /empty: documentIsEmpty\(editor\.state\.doc\)/);
  assert.equal(page.includes('editor.state.doc.textContent.trim() === ""'), false, "text alone never decides empty");
  assert.match(page, /const empty = active === null \? false : active\.empty;/);
});

test("list, table and quote spacing and task checkboxes follow the rendered markup", () => {
  const css = readFileSync(new URL("../apps/dashboard/src/styles/globals.css", import.meta.url), "utf8");
  assert.match(css, /\.markdown-editor li \+ li \{\s*margin-top: calc\(4px \* var\(--doc-page-zoom\)\);/);
  assert.match(css, /\.markdown-editor li ul,\s*\.markdown-editor li ol \{\s*margin-bottom: 0;/);
  assert.match(css, /\.markdown-editor ul\s*\{\s*list-style: disc;\s*padding-left: 1\.5em;\s*\}/);
  for (const container of ["li", "td", "th", "blockquote"])
    assert.match(
      css,
      new RegExp(`\\.markdown-editor ${container} p:last-child`),
      `a last paragraph inside ${container} has no margin below`,
    );
  const lastParagraphRule = css.slice(css.indexOf(".markdown-editor li p:last-child"));
  assert.match(lastParagraphRule.slice(0, lastParagraphRule.indexOf("\n}\n")), /margin-bottom: 0;/);
  assert.match(
    css,
    /\.markdown-editor ul\[data-type="taskList"\] > li \{\s*display: flex;\s*align-items: baseline;\s*gap: 0\.7em;/,
  );
  assert.match(css, /\.markdown-editor ul\[data-type="taskList"\] > li > label/);
  assert.match(css, /\.markdown-editor ul\[data-type="taskList"\] > li > div \{\s*flex: 1;\s*min-width: 0;/);
  assert.equal(css.includes('li[data-type="taskItem"]'), false, "the markup never carries taskItem on the li");
});

test("the bar menus return focus to the document and the dock returns it to Tabs", () => {
  const read = (path: string) => readFileSync(new URL(`../apps/dashboard/src/${path}`, import.meta.url), "utf8");
  const bar = read("components/editor/document-bar.tsx");
  assert.match(bar, /returnFocus=\{returnFocus\}/);
  assert.match(bar, /get current\(\): HTMLElement \| null/);
  assert.match(bar, /if \(menuChosen\.current\) return editorDom\.current;/);
  assert.match(
    bar,
    /if \(usable && \(menuChosen\.current \|\| menuOpener\.current === editorDom\.current\)\) editor\.commands\.focus\(\);/,
    "choosing an option or closing with Esc from the document focuses the document again",
  );
  assert.match(bar, /const choose = \(run: \(\) => void\) => \(\) => \{/);
  assert.match(
    bar,
    /menuOpener\.current = document\.activeElement instanceof HTMLElement \? document\.activeElement : null/,
  );
  const page = read("EditorPage.tsx");
  assert.match(
    page,
    /flip: \{ fallbackPlacements: \["bottom"\], boundary: scrollerNode \?\? undefined, padding: 8 \}/,
    "the flip limit is the stage with 8 px of space",
  );
  assert.match(
    page,
    /shift: \{ boundary: scrollerNode \?\? undefined, padding: 8 \}/,
    "the shift limit is the stage with 8 px of space",
  );
  const nav = read("components/chrome/nav-dock.tsx");
  assert.match(nav, /if \(wasOpen\.current && !open\) buttonRef\.current\?\.focus\(\{ preventScroll: true \}\);/);
  assert.match(nav, /cloneElement\(button as ReactElement<\{ ref\?: RefObject<HTMLButtonElement \| null> \}>, \{/);
  assert.match(nav, /ref: buttonRef,/);
  const actionBar = read("components/chrome/action-bar.tsx");
  assert.match(actionBar, /"aria-disabled:bg-bg-raised aria-disabled:hover:bg-bg-raised"/);
  const zoomBar = read("components/chrome/page-zoom-bar.tsx");
  assert.match(zoomBar, /w-\[47\.2px\] min-w-\[47\.2px\]/, "the percentage has a fixed width");
});

test("the bar and the panel share one open suggestions query", () => {
  const read = (path: string) => readFileSync(new URL(`../apps/dashboard/src/${path}`, import.meta.url), "utf8");
  const page = read("EditorPage.tsx");
  const panel = read("components/editor/document-suggestions.tsx");
  assert.match(panel, /export const useOpenSuggestions = \(artifactId: string, tabId: string\) =>/);
  assert.match(panel, /const suggestions = useOpenSuggestions\(artifactId, tabId\);/);
  assert.match(
    page,
    /import DocumentSuggestions, \{ useOpenSuggestions \} from "\.\/components\/editor\/document-suggestions\.tsx";/,
  );
  assert.match(page, /const suggestionsQuery = useOpenSuggestions\(initial\.artifactId, tabId\);/);
  assert.equal(page.includes("listSuggestions("), false, "the shell never opens the suggestions query by hand");
});
