import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import { Editor } from "@tiptap/core";
import { history } from "@tiptap/pm/history";
import { placeableThreadsOf } from "../apps/dashboard/src/comment-anchor-ranges.ts";
import { mapMarkers, selectionOffset, syncMarkers } from "../apps/dashboard/src/editor-comment-markers.ts";
import {
  anchorText,
  anchorFromOffsets,
  mapRenderedSelection,
  sourceBlockSpan,
  commentThreadAtPosition,
} from "@artiflow/domain/comment-anchors";

test("the selected occurrence survives repeated text, formatting, nested cells and overlapping matches", () => {
  for (const [source, text] of [
    ["Una palabra y otra palabra.", "palabra"],
    ["First\n\n[one](https://one) and **one**", "one"],
    ["| A | B |\n| --- | --- |\n| same | same |", "same"],
    ["aaaa", "aa"],
  ] as const) {
    const editor = new Editor({ element: null, extensions: markdownExtensions, content: markdown.parse(source) });
    try {
      const { doc } = editor.state;
      let from = 0;
      doc.descendants((node, pos) => {
        if (node.text?.includes(text)) from = pos + node.text.lastIndexOf(text);
      });
      assert.ok(from);
      const block = doc.resolve(from).index(0);
      const result = mapRenderedSelection(source, text, {
        ...sourceBlockSpan(source, block, block),
        renderedOffset: selectionOffset(doc, from, from + text.length),
      });
      const start = source.lastIndexOf(text);
      assert.deepEqual(result.anchor, anchorFromOffsets(source, start, start + text.length), source);
      assert.deepEqual(result.candidates, []);
    } finally {
      editor.destroy();
    }
  }
});

test("comment markers follow edits at both boundaries and survive stale server coordinates", () => {
  const source = "Hola guido como estas?";
  const editor = new Editor({ element: null, extensions: markdownExtensions, content: markdown.parse(source) });
  try {
    const thread = { id: "thread", quotedText: "como", createdAt: "", anchor: anchorFromOffsets(source, 11, 15)! };
    let state = editor.state;
    let markers = syncMarkers(state.doc, source, [thread], []);
    for (const [pos, text] of [
      [12, "caffa "],
      [22, "!"],
      [1, "como "],
    ] as const) {
      const tr = state.tr.insertText(text, pos);
      markers = mapMarkers(tr, markers);
      state = state.apply(tr);
      markers = syncMarkers(state.doc, state.doc.textContent, [thread], markers);
      const [marker] = markers;
      assert.ok(marker);
      assert.equal(marker.from, state.doc.textContent.lastIndexOf("como") + 1);
      assert.equal(state.doc.textBetween(marker.from, marker.to), "como");
      assert.equal(marker.stale, false);
      assert.equal(commentThreadAtPosition(marker.from, markers, markers), thread.id);
    }
    const changed = mapMarkers(state.tr.insertText("x", markers[0]!.from + 1), markers);
    assert.equal(changed[0]!.stale, true);
  } finally {
    editor.destroy();
  }
});

test("editor selection block indexes map stored noncanonical markdown without editing it", () => {
  const source = "# Heading\n\nsame\n\n> **same** and *more*\n> continuation\n\n| A | B |\n| --- | --- |\n| C | D |\n";
  const editor = new Editor({ element: null, extensions: markdownExtensions, content: markdown.parse(source) });
  try {
    let from = 0,
      to = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === "same" && pos > 15) {
        from = pos;
        to = pos + node.nodeSize;
      }
    });
    assert.ok(from);
    editor.commands.setTextSelection({ from, to });
    const block = editor.state.doc.resolve(from).index(0);
    const result = mapRenderedSelection(
      source,
      editor.state.doc.textBetween(from, to, "\n"),
      sourceBlockSpan(source, block, block),
    );
    assert.equal(anchorText(source, result.anchor!), "same");
    assert.equal(result.anchor!.startLine, 5);
    assert.equal(editor.getMarkdown().includes("same"), true);
  } finally {
    editor.destroy();
  }
});

test("the bar commands expose the exact ordered labels, icons and shortcuts", () => {
  assert.ok("editorCommands" in insertMenu);
  assert.deepEqual(
    insertMenu.editorCommands.map((entry) => [entry.id, entry.label, entry.icon, entry.shortcut ?? null]),
    [
      ["undo", "Undo", "undo", "⌘Z"],
      ["redo", "Redo", "redo", "⇧⌘Z"],
      ["toggleBold", "Bold", "bold", "⌘B"],
      ["toggleItalic", "Italic", "italic", "⌘I"],
      ["toggleStrike", "Strikethrough", "strike", null],
      ["toggleCode", "Code", "code", null],
      ["toggleBulletList", "Bullet list", "list", null],
      ["toggleOrderedList", "Numbered list", "numbers", null],
      ["toggleTaskList", "Task list", "check", null],
      ["setLink", "Link", "link", "⌘K"],
      ["setImage", "Image", "image", null],
      ["insertTable", "Table", "grid", null],
      ["setHorizontalRule", "Divider", "divider", null],
    ],
  );
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  const bar = readFileSync(
    new URL("../apps/dashboard/src/components/editor/document-bar.tsx", import.meta.url),
    "utf8",
  );
  const items = readFileSync(
    new URL("../apps/dashboard/src/components/editor/document-bar-items.ts", import.meta.url),
    "utf8",
  );
  assert.match(bar, /<ActionBar label="Tools" items=\{items\} placement="float"/);
  assert.match(items, /export function documentBarItems/);
  assert.doesNotMatch(bar, /insertOpen|pointerBlock|setGutter|insertMenuPosition|editor-insert/);
  assert.doesNotMatch(page, /insertOpen|pointerBlock|setGutter|insertMenuPosition|editor-insert/);
  assert.match(page, /tools=\{\s*<DocumentBar/);
});

test("the tools bar, the tabs button and the zoom dock live in the shared frame", () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const page = read("apps/dashboard/src/EditorPage.tsx");
  const states = read("apps/dashboard/src/components/editor/document-states.tsx");
  const editor = page.slice(page.indexOf("function DocumentEditor"));
  assert.match(editor, /tools=\{\s*<DocumentBar/);
  assert.match(editor, /dockLeft=\{tabsDock\}/);
  assert.match(editor, /dockRight=\{zoomDock\}/);
  assert.equal(editor.includes("StagePill"), false, "the visible working pill is gone from the editor");
  assert.match(editor, /notice=\{null\}/);
  assert.match(
    editor,
    /const tabsDock =\s+pinnedRevision === null \? \(\s*<DocumentTabSwitcher/,
    "a pinned version hides the tab list",
  );
  assert.match(
    editor,
    /<DocumentTabSwitcher[\s\S]*?canAddTab=\{controls\.addPage\.kind === "enabled"\}/,
    "Add tab follows the addPage control",
  );
  assert.equal(editor.includes("<DocumentFormattingToolbar"), false, "the old toolbar is gone");
  assert.equal(editor.includes("editor-chrome-page"), false, "the tab switcher left the page");
  assert.equal(page.includes("Loading document…"), false, "the loading copy lives in the loading column");
  assert.match(states, /aria-busy="true"/);
  assert.match(states, /<p role="status" className="sr-only">\s*Loading document…\s*<\/p>/);
  assert.match(page, /<DocumentLoadingColumn \/>/);
  assert.match(editor, /<DocumentEmptyPlaceholder \/>/);
  assert.match(
    editor,
    /<ArtifactEmpty title="Nothing here yet" text="It shows up here as soon as someone adds it\." \/>/,
  );
});

test("the editor shows the failure screen, then the inline error, then the loading frame", () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const page = read("apps/dashboard/src/EditorPage.tsx");
  const fallback = page.slice(
    page.indexOf("export function EditorFallback("),
    page.indexOf("function DocumentLoadingFrame("),
  );
  const failureAt = fallback.indexOf("failure !== null && !particular");
  const errorAt = fallback.indexOf('error !== ""');
  const loadingAt = fallback.indexOf("<DocumentLoadingFrame");
  assert.ok(failureAt >= 0, "the shared failure screen handles the failures that are not particular");
  assert.ok(errorAt > failureAt, "the inline error only shows when the failure is particular");
  assert.ok(loadingAt > errorAt, "the loading frame is the last fallback");
  assert.match(
    fallback,
    /<AccessFailureScreen code=\{failure\.code\} version=\{pinnedRevision !== null\} onRetry=\{onRetry\} \/>/,
  );
  assert.match(fallback, /<p role="alert" className="mt-6">\s*\{error\}\s*<\/p>/);
  assert.match(fallback, />Back to library<\/TextLink>/);
  assert.match(fallback, />Open viewer<\/TextLink>/);
  assert.match(fallback, />Back to current<\/TextLink>/);
  assert.equal(fallback.includes("Loading document…"), false, "the loading copy lives in the loading column");
  assert.equal(fallback.includes("aria-busy"), false, "the error section is never busy, because it never loads");
  assert.equal(fallback.includes('role={error ? "alert" : "status"}'), false, "the message is always an alert");
  const call = page.slice(page.indexOf("<EditorFallback"), page.indexOf("<DocumentShell"));
  assert.match(call, /failure=\{failure\}/);
  assert.match(call, /particular=\{particular\}/);
  assert.match(call, /error=\{error\}/);
  assert.match(call, /onRetry=\{\(\) => \{\s*void documentQuery\.refetch\(\);\s*\}\}/);
  assert.equal(page.includes("unknownRevision"), false, "the old inline unknown-revision flag is gone");
  assert.equal(page.includes("UNKNOWN_REVISION_NOTICE"), false, "the old inline notice import is gone");
});

test("the document top bar reports its state through the shared status button", () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const page = read("apps/dashboard/src/EditorPage.tsx");
  const styles = read("apps/dashboard/src/styles/globals.css");
  const viewer = read("apps/dashboard/src/view/HtmlViewPage.tsx");
  const status = read("apps/dashboard/src/artifact-status.ts");
  assert.match(page, /documentStatus\(\{/, "the document derives its status from plain state");
  assert.match(page, /withdrawn: rawStatus === "readonly"/, "the editing-withdrawn state reaches the status");
  assert.match(page, /conflict: rawStatus === "conflict"/);
  assert.match(status, /title: "Saved and published"/);
  assert.match(status, /title: "Saving"/);
  assert.equal(styles.includes(".artifact-status"), false, "the old status chip style is gone");
  assert.equal(page.includes("editor-topbar-version"), false, "the document topbar renders no revision chip");
  assert.equal(viewer.includes("editor-topbar-version"), false, "the html viewer follows the same header");
  assert.equal(styles.includes(".editor-topbar-version"), false, "the chip style is gone");
  assert.equal(page.includes("v{revisionNumber}"), false);
});

test("command active predicates follow marks, lists, link and table selections", () => {
  assert.ok("editorCommands" in insertMenu);
  const expected: Record<string, string> = {
    toggleBold: "bold",
    toggleItalic: "italic",
    toggleStrike: "strike",
    toggleCode: "code",
    toggleBulletList: "bulletList",
    toggleOrderedList: "orderedList",
    toggleTaskList: "taskList",
    setLink: "link",
    insertTable: "table",
  };
  const toggles = insertMenu.editorCommands.filter((e) => e.active);
  assert.deepEqual(
    toggles.map((e) => e.id),
    Object.keys(expected),
  );
  for (const entry of toggles) {
    const editor = new Editor({ element: null, extensions: markdownExtensions, content: markdown.parse("Text") });
    try {
      editor.commands.setTextSelection({ from: 1, to: 5 });
      assert.equal(entry.active!(editor), false);
      assert.equal(entry.run(editor.chain(), "https://example.test").run(), true);
      assert.equal(editor.isActive(expected[entry.id]!), true);
      assert.equal(entry.active!(editor), true);
      editor.commands.setContent(markdown.parse("Plain"), { emitUpdate: false });
      editor.commands.setTextSelection({ from: 1, to: 6 });
      assert.equal(entry.active!(editor), false, "active state follows the next selection rather than sticking");
    } finally {
      editor.destroy();
    }
  }
});
import { Autosave, AUTOSAVE_MS } from "../apps/dashboard/src/editor-autosave.ts";
import * as insertMenu from "../apps/dashboard/src/editor-markdown.ts";
import { markdown, markdownExtensions } from "../apps/dashboard/src/editor-markdown.ts";
import { getDocument, saveDocument, openArtifact } from "../apps/dashboard/src/editor-api.ts";
import { listRevisions, restoreRevision } from "../apps/dashboard/src/revisions/revisions-api.ts";
import { SELECTION_MENU_KEY } from "../apps/dashboard/src/components/editor/selection-menu-key.ts";
import { EditorState, Plugin } from "@tiptap/pm/state";
import { Schema } from "@tiptap/pm/model";

test("block dropdown options match the installed schema and current selection", () => {
  assert.ok("blockTypes" in insertMenu, "shared block dropdown contract exists");
  const entries = insertMenu.blockTypes;
  assert.deepEqual(
    entries.map(({ label, command, schema }) => [label, command, schema]),
    [
      ["Text", "setParagraph", "paragraph"],
      ["Heading 1", "setHeading", "heading"],
      ["Heading 2", "setHeading", "heading"],
      ["Heading 3", "setHeading", "heading"],
      ["Quote", "toggleBlockquote", "blockquote"],
      ["Code block", "toggleCodeBlock", "codeBlock"],
    ],
  );
  const editor = new Editor({ element: null, extensions: markdownExtensions, content: markdown.parse("Text") });
  try {
    for (const entry of entries) {
      assert.equal(typeof editor.commands[entry.command as keyof typeof editor.commands], "function", entry.label);
      assert.ok(editor.schema.nodes[entry.schema] || editor.schema.marks[entry.schema], entry.schema);
      assert.ok(entry.icon);
      const fresh = new Editor({
        element: null,
        extensions: markdownExtensions,
        content: markdown.parse(entry.schema === "paragraph" ? "# Text" : "Text"),
      });
      try {
        fresh.commands.setTextSelection({ from: 1, to: 5 });
        assert.equal(entry.run(fresh.chain()).run(), true, entry.label);
        const json = JSON.stringify(fresh.getJSON());
        assert.ok(json.includes(`"type":"${entry.schema}"`), `${entry.label} inserts its declared schema type`);
        if (entry.attrs) assert.ok(json.includes(`"level":${entry.attrs.level}`));
        assert.equal(insertMenu.currentBlockType(fresh), entry.label);
      } finally {
        fresh.destroy();
      }
    }
    assert.deepEqual(
      entries.filter((entry) => entry.command === "setHeading").map((entry) => entry.attrs),
      [{ level: 1 }, { level: 2 }, { level: 3 }],
    );
  } finally {
    editor.destroy();
  }
});

test("the command table preserves image, divider, table and history commands", () => {
  const entries = insertMenu.editorCommands;
  for (const [command, schema] of [
    ["setImage", "image"],
    ["setHorizontalRule", "horizontalRule"],
    ["insertTable", "table"],
  ]) {
    const editor = new Editor({ element: null, extensions: markdownExtensions, content: markdown.parse("Text") });
    try {
      editor.registerPlugin(history());
      const before = editor.getJSON();
      assert.equal(
        entries
          .find((e) => e.id === command)!
          .run(editor.chain(), "https://example.test/media")
          .run(),
        true,
      );
      const after = editor.getJSON();
      assert.ok(JSON.stringify(after).includes(`"type":"${schema}"`));
      assert.equal(
        entries
          .find((e) => e.id === "undo")!
          .run(editor.chain(), "")
          .run(),
        true,
      );
      assert.deepEqual(editor.getJSON(), before);
      assert.equal(
        entries
          .find((e) => e.id === "redo")!
          .run(editor.chain(), "")
          .run(),
        true,
      );
      assert.deepEqual(editor.getJSON(), after);
    } finally {
      editor.destroy();
    }
  }
});

test("the bar floats with the shared action bar and the selection bubble uses the shared toolbar", () => {
  const css = readFileSync(new URL("../apps/dashboard/src/styles/globals.css", import.meta.url), "utf8");
  assert.equal(css.includes(".editor-formatting"), false, "the old flow toolbar styles are gone");
  assert.equal(css.includes(".selection-bubble"), false, "the old bubble style is gone");
  assert.match(css, /\.editor-icon\[aria-pressed="true"\][^}]*background: var\(--selected\)/);
  assert.match(
    css,
    /\.editor-canvas \{[^}]*width: min\(calc\(660px \* var\(--doc-page-zoom\)\), calc\(100% - 48px\)\);/,
    "the column keeps the design width and scales with the zoom",
  );
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  assert.match(page, /<BubbleMenu\s+editor=\{editor\}/);
  assert.match(page, /<SelectionMenu[^]*?canComment=\{menuCanComment\}/);
  assert.match(page, /<SelectionMenu[^]*?canFormat=\{menuCanFormat\}/);
  const menu = readFileSync(
    new URL("../apps/dashboard/src/components/editor/selection-menu.tsx", import.meta.url),
    "utf8",
  );
  assert.match(menu, /<Toolbar[^>]*label="Selection actions"/s);
  assert.match(menu, /gap-px rounded-\[11px\] border border-line-strong bg-bg-raised p-1 shadow-bar/);
});

test("the selection menu hides through its own plugin key and closes on the dismiss stack", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const page = read("../apps/dashboard/src/EditorPage.tsx");
  const menu = read("../apps/dashboard/src/components/editor/selection-menu.tsx");
  assert.doesNotMatch(page, /setMeta\("bubbleMenu"/, "the default bubble menu key never reached the plugin");
  assert.match(page, /pluginKey=\{SELECTION_MENU_KEY\}/);
  assert.match(page, /useDismissLayer\(menuOpen, hideSelectionMenu, DISMISS_LEVEL\.selection\)/);
  assert.doesNotMatch(page, /event\.key === "Escape"/, "Escape belongs to the dismiss stack, not a window listener");
  assert.match(page, /onShow: \(\) => setMenuOpen\(true\)/);
  assert.match(page, /onHide: \(\) => setMenuOpen\(false\)/);
  assert.match(page, /selectionCommentShortcut\(\(\) => commentShortcut\.current\(\)\)/);
  assert.match(menu, /label="Comment on this"/);
  assert.match(menu, /shortcut="C"/);
  assert.equal(menu.includes("showLabel"), false, "the bubble is icons only");
  assert.match(
    page,
    /if \(editor === null \|\| editing \|\| !canCreateComment \|\| editRefused\) return;/,
    "a non-editable commenter gets the Mod-Alt-m shortcut from a window listener",
  );
  const start = page.slice(page.indexOf("const startComment"), page.indexOf("commentShortcut.current = startComment"));
  assert.match(start, /if \(!editor \|\| !canCreateComment \|\| !comments\.canComment \|\| editRefused\) return false/);
  assert.match(start, /panel\.open\("comments"\)/, "commenting opens the comments panel");
  const shell = page.slice(page.indexOf("function DocumentShell"), page.indexOf("function DocumentEditor"));
  assert.match(shell, /useArtifactPanel\(\{ commentStorage: commentStorage\.current \}\)/, "the shell owns one panel");
  assert.match(start, /hideSelectionMenu\(\)/);
  assert.doesNotMatch(start, /commentsVisible|onData/, "commenting never waits for the panel to exist");
  assert.match(menu, /export const SELECTION_COMMENT_SHORTCUT = "Mod-Alt-m"/);
  const schema = new Schema({ nodes: { doc: { content: "text*" }, text: {} } });
  const state = EditorState.create({ schema, plugins: [new Plugin({ key: SELECTION_MENU_KEY })] });
  assert.equal(
    state.tr.setMeta(SELECTION_MENU_KEY, "hide").getMeta(SELECTION_MENU_KEY),
    "hide",
    "the bubble menu transaction handler reads exactly this meta",
  );
  assert.equal(
    state.tr.setMeta(SELECTION_MENU_KEY, "hide").getMeta("bubbleMenu"),
    undefined,
    "the old string key is what silently hid nothing",
  );
});

const doc = {
  artifactId: "a",
  title: "Notes",
  kind: "markdown" as const,
  revisionId: "r1",
  revisionNumber: 1,
  text: "old",
  seq: 4,
  publishedSeq: 2,
};
const ok = (revisionId = "r2", seq?: number) => ({
  ok: true as const,
  value: { revisionId, revisionNumber: 2, ...(seq === undefined ? {} : { seq }) },
});
const failure = (code: string) => ({ ok: false as const, code, error: "Failed", signInRequired: false });
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

function editorWiring(session: Autosave | null, text: string, collab: object | null = null) {
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  const update = page.match(/onUpdate:\s*(\([^\n]+\) => \{[^]*?\}),/)!;
  const editable = page.match(/useEffect\(\(\) => \{\s*(editor\?\.setEditable\([^;]+\));\s*\}, \[editor, editing\]\)/)!;
  assert.ok(update, "page update callback exists");
  assert.ok(editable, "page editable-state effect exists");
  assert.equal((page.match(/\.setEditable\(/g) ?? []).length, 1, "one effect sets the effective editing state");
  const onUpdate = compileFunction(`return ${update[1]}`, ["session", "collab", "setState"])(
    { current: session },
    collab,
    () => {},
  );
  const editor = new Editor({ element: null, extensions: markdownExtensions, content: markdown.parse(text), onUpdate });
  return {
    editor,
    setEditing: (editing: boolean) => compileFunction(editable[1]!, ["editor", "editing"])(editor, editing),
  };
}

const seeded =
  "# Quiet Observatory\n\nA copper lantern guides patient travelers across silver meadows while distant mountains shelter curious birds beneath violet skies.\n\n| Season | Place | Detail |\n| --- | --- | --- |\n| Spring | Valley | Blossom |\n| Winter | Ridge | Snow |\n";

for (const transition of ["mount", "restore", "reload"] as const) {
  test(`${transition}: initial/programmatic serialization stays saved without scheduling a flush`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const initial = { ...doc, text: seeded };
    const content = new Editor({ element: null, extensions: markdownExtensions, content: markdown.parse(seeded) });
    const serialized = content.getMarkdown();
    assert.notEqual(serialized, seeded, "fixture exercises noncanonical stored markdown");
    let saves = 0;
    const session = new Autosave(
      initial,
      async () => {
        saves++;
        return ok();
      },
      () => {},
      () => {},
      serialized,
    );
    const flushSpy = t.mock.method(session, "flush");
    const { editor } = editorWiring(session, seeded);
    try {
      if (transition !== "mount") {
        assert.equal(transition === "restore" ? session.beginRestore() : session.beginReload(), true);
        session.replace(initial, serialized);
      }
      editor.emit("update", { editor, transaction: editor.state.tr, appendedTransactions: [] });
      assert.deepEqual([session.state.status, session.state.dirty, session.state.text], ["saved", false, seeded]);
      t.mock.timers.tick(AUTOSAVE_MS + 12000);
      await flush();
      assert.equal(flushSpy.mock.callCount(), 0, "no flush scheduled by initialization");
      assert.equal(saves, 0);
      assert.equal(session.state.revisionId, "r1");
      editor.view.dispatch(editor.state.tr.insertText("User ", 1));
      assert.equal(session.state.status, "unsaved");
      session.change(serialized);
      assert.deepEqual(
        [session.state.status, session.state.dirty, session.state.text],
        ["saved", false, seeded],
        "reverting an edit must retain stored comment coordinates",
      );
      t.mock.timers.tick(AUTOSAVE_MS);
      await flush();
      assert.equal(saves, 0, "reverted edits do not save normalized source");
      session.change(editor.getMarkdown());
      t.mock.timers.tick(AUTOSAVE_MS);
      await flush();
      assert.equal(saves, 1, "genuine edit still saves");
    } finally {
      session.dispose();
      content.destroy();
      editor.destroy();
    }
  });
}

for (const [name, source] of [
  ["heading", "# Quiet Observatory"],
  ["paragraph", seeded.split("\n\n")[1]!],
  ["table", seeded.split("\n\n")[2]!],
  ["complete seeded document", seeded],
] as const) {
  test(`seeded ${name} round-trip is structurally lossless and serialization is idempotent`, () => {
    const parsed = markdown.parse(source);
    const canonical = markdown.serialize(parsed);
    assert.deepEqual(markdown.parse(canonical), parsed);
    assert.equal(markdown.serialize(markdown.parse(canonical)), canonical);
  });
}

test("page initializes and replaces autosave with the editor serialization baseline", () => {
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  assert.match(page, /setState,\s*refreshDocument,\s*editor\.getMarkdown\(\)/);
  assert.match(
    page,
    /session\.current = controller;\s+setState\(controller\.state\)/,
    "a recreated controller must synchronize the rendered save state",
  );
  assert.match(page, /controller\.replace\(result\.value, editor\?\.getMarkdown\(\)\)/);
  assert.match(page, /controller\.replace\(document\.value, editor\?\.getMarkdown\(\)\)/);
});

for (const transition of ["mount", "restore", "reload"] as const) {
  test(`${transition} does not dirty or autosave programmatic content; first user edit still debounces`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const text = "# Notes\n\nOriginal paragraph.\n";
    const calls: unknown[] = [];
    let committed = 0;
    const initial = { ...doc, text };
    const session = new Autosave(
      initial,
      async (source, revision) => {
        calls.push([source, revision]);
        return ok("r3");
      },
      () => {},
      () => {
        committed++;
      },
    );
    const { editor, setEditing } = editorWiring(session, text);
    try {
      setEditing(true);
      if (transition !== "mount") {
        session.change("pending local edit");
        assert.equal(transition === "restore" ? session.beginRestore() : session.beginReload(), true);
        setEditing(false);
        editor.commands.setContent(markdown.parse(text), { emitUpdate: false });
        session.replace({ ...initial, revisionId: "r2", revisionNumber: 2 });
        setEditing(true);
      }
      t.mock.timers.tick(AUTOSAVE_MS + 500);
      await flush();
      assert.deepEqual(calls, [], "no save without user input");
      assert.equal(committed, 0);
      assert.deepEqual(session.state, {
        text,
        revisionId: transition === "mount" ? "r1" : "r2",
        revisionNumber: transition === "mount" ? 1 : 2,
        seq: 4,
        dirty: false,
        status: "saved",
        ...(transition === "mount" ? {} : { code: undefined }),
      });
      editor.view.dispatch(editor.state.tr.insertText("User ", 1));
      assert.equal(session.state.dirty, true);
      assert.equal(session.state.status, "unsaved");
      t.mock.timers.tick(AUTOSAVE_MS - 1);
      assert.deepEqual(calls, []);
      t.mock.timers.tick(1);
      await flush();
      assert.deepEqual(calls, [[editor.getMarkdown(), transition === "mount" ? "r1" : "r2"]]);
      assert.equal(session.state.dirty, false);
      assert.equal(session.state.status, "saved");
      assert.equal(committed, 1);
    } finally {
      session.dispose();
      editor.destroy();
    }
  });
}

test("a live collaboration session keeps the HTTP autosave idle while the fallback still saves", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const initial = { ...doc, text: "# Notes\n\nOriginal paragraph.\n" };
  const saves: unknown[] = [];
  const session = new Autosave(
    initial,
    async (text, revision) => {
      saves.push([text, revision]);
      return ok("r2");
    },
    () => {},
    () => {},
  );
  try {
    const live = editorWiring(session, initial.text, { doc: null });
    live.editor.view.dispatch(live.editor.state.tr.insertText("Live ", 1));
    t.mock.timers.tick(AUTOSAVE_MS + 1000);
    await flush();
    assert.deepEqual(saves, [], "a live session never reaches the HTTP save");
    assert.deepEqual([session.state.status, session.state.dirty], ["saved", false]);
    assert.equal(live.editor.getText().includes("Live"), true, "the edit still reaches the editor");

    const fallback = editorWiring(session, initial.text, null);
    fallback.editor.view.dispatch(fallback.editor.state.tr.insertText("Offline ", 1));
    assert.equal(session.state.status, "unsaved", "without a session the edit is the autosave path");
    t.mock.timers.tick(AUTOSAVE_MS);
    await flush();
    assert.equal(saves.length, 1, "the HTTP autosave is the one in use without a socket");
  } finally {
    session.dispose();
  }
});

test("comment decoration and bubble dismissal transactions never dirty or schedule autosave", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const initial = { ...doc, text: "**Hello** world\n" };
  let saves = 0;
  const session = new Autosave(
    initial,
    async () => {
      saves++;
      return ok();
    },
    () => {},
    () => {},
  );
  const { editor } = editorWiring(session, initial.text);
  try {
    editor.view.dispatch(editor.state.tr.setMeta("commentMarkers", true));
    editor.commands.setTextSelection({ from: 1, to: 6 });
    editor.commands.setMeta(SELECTION_MENU_KEY, "hide");
    editor.view.dispatch(editor.state.tr.setMeta("commentMarkers", true));
    t.mock.timers.tick(AUTOSAVE_MS + 1);
    await flush();
    assert.deepEqual(
      [session.state.text, session.state.status, session.state.dirty, saves],
      [initial.text, "saved", false, 0],
    );
    editor.view.dispatch(editor.state.tr.insertText("!", 6));
    t.mock.timers.tick(AUTOSAVE_MS);
    await flush();
    assert.equal(saves, 1, "real typing still saves");
  } finally {
    editor.destroy();
    session.dispose();
  }
});

test("canvas comment handlers navigate without editing; plain clicks, modified Enter and selections retain defaults", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  const click = page.match(/^([ \t]*)handleClick: (\(view, position, event\) => \{[^]*?\n\1\}),/m)!;
  const key = page.match(/^([ \t]*)handleKeyDown: (\(view, event\) => \{[^]*?\n\1\}),/m)!;
  assert.ok(click);
  assert.ok(key);
  const initial = { ...doc, text: "Hello world" };
  let saves = 0;
  const session = new Autosave(
    initial,
    async () => {
      saves++;
      return ok();
    },
    () => {},
    () => {},
  );
  const { editor } = editorWiring(session, initial.text);
  const threads = [
    {
      id: "thread",
      anchor: { kind: "text-range", startLine: 1, startCol: 1, endLine: 1, endCol: 6 },
      createdAt: "2026-01-01",
    },
  ];
  const ranges = [{ id: "thread", from: 1, to: 6, stale: false, className: "comment-marker" }];
  const selected: string[] = [];
  const instantiate = (body: string) =>
    compileFunction(`return ${body}`, [
      "markerRanges",
      "markers",
      "commentThreadAtPosition",
      "selectThread",
      "Element",
      "placeableThreadsOf",
    ])(
      () => ranges,
      { current: { source: initial.text, blocks: [], data: { comments: threads } } },
      commentThreadAtPosition,
      (id: string) => selected.push(id),
      class {},
      placeableThreadsOf,
    );
  const handleClick = instantiate(click[2]!);
  const handleKeyDown = instantiate(key[2]!);
  try {
    const before = editor.getJSON();
    assert.equal(handleClick(editor.view, 2, { target: null }), false, "comment clicks preserve native selection");
    assert.deepEqual(selected, ["thread"]);
    assert.equal(handleClick(editor.view, 9, { target: null }), false);
    assert.deepEqual(selected, ["thread"], "plain clicks do not navigate");
    editor.commands.setTextSelection(2);
    assert.equal(handleKeyDown(editor.view, { key: "Enter" }), true);
    assert.deepEqual(selected, ["thread", "thread"]);
    for (const event of [
      { key: "x" },
      ...["shiftKey", "ctrlKey", "metaKey", "altKey", "isComposing"].map((modifier) => ({
        key: "Enter",
        [modifier]: true,
      })),
    ])
      assert.equal(handleKeyDown(editor.view, event), false);
    editor.commands.setTextSelection({ from: 2, to: 4 });
    assert.equal(handleKeyDown(editor.view, { key: "Enter" }), false);
    editor.commands.setTextSelection(9);
    assert.equal(handleKeyDown(editor.view, { key: "Enter" }), false);
    assert.deepEqual(selected, ["thread", "thread"]);
    assert.deepEqual(editor.getJSON(), before);
    t.mock.timers.tick(AUTOSAVE_MS + 1);
    await flush();
    assert.deepEqual(
      [saves, session.state.dirty, session.state.revisionId, session.state.text],
      [0, false, "r1", initial.text],
    );
  } finally {
    editor.destroy();
    session.dispose();
  }
});

test("autosave debounces 1500ms, uses CAS, refreshes history and preserves edits during a save", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls: unknown[] = [];
  let resolve!: (result: ReturnType<typeof ok>) => void;
  let refreshed = 0;
  const session = new Autosave(
    doc,
    async (text, revision) => {
      calls.push([text, revision]);
      return calls.length === 1
        ? new Promise((done) => {
            resolve = done;
          })
        : ok("r3");
    },
    () => {},
    () => {
      refreshed++;
    },
  );
  session.change("a");
  t.mock.timers.tick(1000);
  session.change("b");
  t.mock.timers.tick(1499);
  assert.deepEqual(calls, []);
  assert.equal(session.state.status, "unsaved");
  t.mock.timers.tick(1);
  assert.equal(session.state.status, "saving");
  assert.deepEqual(calls, [["b", "r1"]]);
  session.change("c");
  t.mock.timers.tick(2000);
  assert.equal(calls.length, 1);
  resolve(ok());
  await flush();
  assert.equal(session.state.text, "c");
  assert.equal(session.state.status, "unsaved");
  assert.equal(refreshed, 1);
  t.mock.timers.tick(1500);
  await flush();
  assert.deepEqual(calls, [
    ["b", "r1"],
    ["c", "r2"],
  ]);
  assert.equal(session.state.status, "saved");
  assert.equal(refreshed, 2);
  session.dispose();
});

for (const [code, status] of [
  ["concurrent_edit", "conflict"],
  ["forbidden", "readonly"],
  ["too_large", "error"],
  ["network", "error"],
] as const) {
  test(`${code} preserves local text and stops automatic retries`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let calls = 0;
    const session = new Autosave(
      doc,
      async () => {
        calls++;
        return failure(code);
      },
      () => {},
      () => assert.fail("history must not refresh"),
    );
    session.change("local");
    t.mock.timers.tick(1500);
    await flush();
    assert.equal(session.state.status, status);
    assert.equal(session.state.text, "local");
    assert.equal(session.state.revisionId, "r1");
    t.mock.timers.tick(10000);
    assert.equal(calls, 1);
    session.change("more");
    t.mock.timers.tick(1500);
    assert.equal(calls, 1);
    session.dispose();
  });
}

test("unchanged text, reverted edits and disposed sessions never save", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const session = new Autosave(
    doc,
    async () => assert.fail("unexpected save"),
    () => {},
    () => {},
  );
  session.change("old");
  session.change("new");
  session.change("old");
  t.mock.timers.tick(2000);
  assert.equal(session.state.status, "saved");
  session.change("new");
  session.dispose();
  t.mock.timers.tick(2000);
});

test("restore pauses pending autosave, reload replaces the base, and future saves use the restored revision", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls: unknown[] = [];
  const session = new Autosave(
    doc,
    async (text, revision) => {
      calls.push([text, revision]);
      return ok("r4");
    },
    () => {},
    () => {},
  );
  session.change("unsaved");
  assert.equal(session.beginRestore(), true);
  session.change("must not apply");
  t.mock.timers.tick(5000);
  assert.deepEqual(calls, []);
  assert.equal(session.state.text, "unsaved");
  session.replace({ ...doc, text: "restored", revisionId: "r3", revisionNumber: 3 });
  assert.equal(session.state.status, "saved");
  assert.equal(session.state.dirty, false);
  session.change("new edits");
  t.mock.timers.tick(1500);
  await flush();
  assert.deepEqual(calls, [["new edits", "r3"]]);
  session.reject("concurrent_edit");
  assert.equal(session.beginRestore(), false);
  assert.equal(session.beginReload(), true);
  session.replace(doc);
  assert.equal(session.state.status, "saved");
  session.reject("forbidden");
  assert.equal(session.beginRestore(), false);
  assert.equal(session.beginReload(), true);
  session.replace(doc);
  assert.equal(session.state.status, "readonly");
  session.dispose();
});

test("editor wiring keeps explicit discard confirmations, history and reader controls", () => {
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  assert.match(page, /window\.confirm\("Reload from server and discard your unsaved local edits\?"\)/);
  assert.match(page, /window\.confirm\(\s*`Restore version/);
  assert.match(page, /restoreRevision\(\{/);
  assert.match(page, /<VersionHistoryPanel/);
  assert.match(page, /editor\?\.setEditable\(editing, false\)/);
  assert.match(page, /emitUpdate: false/);
  assert.match(page, /beforeunload/);
  assert.match(page, /restoringId=\{restoringId\}/);
  const router = readFileSync(new URL("../apps/dashboard/src/router.tsx", import.meta.url), "utf8");
  assert.match(router, /<EditorPage artifactId=/);
  for (const file of ["LibraryPage.tsx", "CommandPalette.tsx"]) {
    assert.match(
      readFileSync(new URL(`../apps/dashboard/src/${file}`, import.meta.url), "utf8"),
      /openArtifact\(artifact, window\.location\)/,
    );
  }
});

test("a caller who may only read keeps the document and the comments, and loses every edit action", () => {
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  assert.match(
    page,
    /const canEdit = embed \? false : detail\?\.canEdit === true;/,
    "the detail alone says who may edit",
  );
  assert.match(page, /const readOnly = !canEdit \|\| editRefused;/, "a caller who may not edit is read-only");
  assert.match(page, /commentLocked: editRefused/, "and reading alone does not lock the comments");
  assert.match(
    page,
    /const role: ArtifactAccess = embed \|\| detail === null \? "reader" : artifactRoleOf\(detail\);/,
    "one function gives the role",
  );
  assert.match(page, /artifactControlsOf\(\{/, "the controls follow the role");
  assert.match(page, /documentStatus\(\{/, "the status comes from the shared table");
  assert.match(
    page,
    /if \(!editor \|\| collab !== null \|\| !canEdit\) return;\n\s*const opening = initialRef\.current;\n\s*const controller = new Autosave\(\s*opening,/,
    "no autosave runs for a reader",
  );
  assert.match(
    page,
    /const collabTarget = document === null \|\| switched \|\| !mode\.collab \? null : tabId;/,
    "and no collaboration session opens",
  );
  assert.match(
    page,
    /if \(collabTarget === null \|\| session.isPending\) return;/,
    "the effect bails without a target",
  );
  assert.match(
    page,
    /readOnlyViewer \|\| liveCollab !== null/,
    "a reader renders without a session and a live view only sees the matching session",
  );
  assert.match(
    page,
    /<VersionHistoryPanel[\s\S]*?controls=\{controls\}/,
    "restoring a version follows the shared control table",
  );
  assert.doesNotMatch(page, /Restore version \$\{revision\./, "the old history list with its own restore rule is gone");
  assert.match(page, /const comments = useArtifactComments\(\{/, "the comment panel still mounts for a reader");
});

test("the editor offers sharing only to a caller who can share, through the shared bar", () => {
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  const bar = readFileSync(
    new URL("../apps/dashboard/src/components/chrome/artifact-top-bar.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    page,
    /const role: ArtifactAccess = embed \|\| detail === null \? "reader" : artifactRoleOf\(detail\);/,
    "the role comes from the detail",
  );
  assert.match(page, /access: role,/, "the control table reads that role");
  assert.match(bar, /controls\.share\.kind === "absent"/, "Share is driven by the control table");
  assert.doesNotMatch(page, /<IconAction icon="users"/, "no loose Share action sits in the bar");
  assert.match(
    bar,
    /<ShareWindow[\s\S]*?artifactId=\{artifactId\}[\s\S]*?kind=\{kind\}/,
    "the shared bar uses the shared share window",
  );
  assert.equal(page.includes("<ShareModal"), false, "the document keeps no copy of the share surface");
});

test("the document chrome renders the shared artifact top bar with its version action", () => {
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  assert.match(
    page,
    /<ArtifactTopBar\s+artifactId=\{initial\.artifactId\}\s+kind="markdown"\s+title=\{title\}\s+titleId="editor-title"/,
  );
  assert.equal(page.includes("editor-topbar"), false, "the handwritten topbar class is gone from the page");
  assert.equal((page.match(/<header\b/g) ?? []).length, 0, "the page never draws its own header");
  assert.match(page, /labelledBy="editor-title"/);
  assert.match(page, /style=\{\{ "--doc-page-zoom": String\(pageZoom\) \} as CSSProperties\}/);
  assert.match(
    page,
    /number: revisionNumber > 0 \? revisionNumber : null/,
    "the version action names the current revision or nothing",
  );
  assert.match(page, /old: pinnedRevision !== null/);
  assert.match(page, /onReturn: \(\) => onOpenRevision\(null\)/);
  assert.match(page, /exportTab=\{tabId\}/);
  assert.equal(page.includes("menu={{"), false, "the view no longer hand-builds the menu");
  assert.equal(page.includes("actionsLabel="), false);
});
test("GFM markdown round-trips document structure, including tasks, tables, links, images and fenced code", () => {
  const text =
    "# Title\n\n## Subheading\n\n**bold** *emphasis* ~~gone~~ [link](https://example.com) `inline`\n\n- one\n  - nested\n\n1. first\n2. second\n\n- [x] done\n- [ ] pending\n\n> quotation\n\n```ts\nconst x = 1;\n```\n\n| Name | Value |\n| --- | --- |\n| a | b |\n\n![alt](https://example.com/image.png)\n\n---\n";
  const parsed = markdown.parse(text);
  const serialized = markdown.serialize(parsed);
  assert.deepEqual(markdown.parse(serialized), parsed);
  for (const type of [
    "heading",
    "bold",
    "italic",
    "strike",
    "link",
    "code",
    "bulletList",
    "orderedList",
    "taskList",
    "blockquote",
    "codeBlock",
    "table",
    "image",
    "horizontalRule",
  ]) {
    assert.ok(JSON.stringify(parsed).includes(`"type":"${type}"`), type);
  }
});

test("editing requests reuse same-origin JSON/Origin conventions and retain typed failures", async () => {
  const original = globalThis.fetch;
  const calls: { url: string; init: RequestInit }[] = [];
  const replies = [
    doc,
    { revisions: [{ id: "r1", revisionNumber: 1, sizeBytes: 3, createdAt: "2026-01-01T00:00:00Z" }] },
    { revisionId: "r2", revisionNumber: 2 },
    { revisionId: "r4", revisionNumber: 4 },
    { revisionId: "r3", revisionNumber: 3 },
  ];
  globalThis.fetch = (async (url, init) => {
    calls.push({ url: String(url), init: init! });
    return Response.json(replies.shift());
  }) as typeof fetch;
  try {
    assert.deepEqual(await getDocument("a"), { ok: true, value: doc });
    assert.equal((await listRevisions("a")).ok, true);
    assert.equal((await saveDocument("a", "next", "r1", 4)).ok, true);
    assert.equal((await saveDocument("a", "whole", "r1")).ok, true);
    assert.equal((await restoreRevision({ artifactId: "a", revisionId: "r1", expectedRevisionId: "r2" })).ok, true);
    assert.deepEqual(
      calls.map((c) => [c.url, c.init.method]),
      [
        ["/api/artifacts/a/document", "GET"],
        ["/api/artifacts/a/revisions", "GET"],
        ["/api/artifacts/a/document", "PUT"],
        ["/api/artifacts/a/document", "PUT"],
        ["/api/artifacts/a/revisions/r1/restore", "POST"],
      ],
    );
    for (const c of calls) assert.equal(c.init.credentials, "same-origin");
    for (const c of calls.slice(2))
      assert.deepEqual(c.init.headers, {
        "content-type": "application/json",
        accept: "application/json",
        origin: "http://127.0.0.1:5173",
      });
    assert.deepEqual(JSON.parse(calls[2]!.init.body as string), { text: "next", expectedSeq: 4 });
    assert.deepEqual(
      JSON.parse(calls[3]!.init.body as string),
      { text: "whole", expectedRevisionId: "r1" },
      "a save without a sequence names the revision instead, never both",
    );
    assert.deepEqual(JSON.parse(calls[4]!.init.body as string), { expectedRevisionId: "r2" });
    for (const [status, error] of [
      [409, "concurrent_edit"],
      [413, "too_large"],
      [403, "forbidden"],
    ] as const) {
      globalThis.fetch = (async () => Response.json({ error }, { status })) as typeof fetch;
      const result = await saveDocument("a", "local", "r1", 4);
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.code, error);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test("a read-only document without sequences still loads for a reader, while an editable one must carry them", async () => {
  const original = globalThis.fetch;
  const readOnly = {
    artifactId: "a",
    title: "Plan",
    kind: "markdown",
    revisionId: "r1",
    revisionNumber: 1,
    text: "# Plan",
    readOnly: true,
  };
  const replies: unknown[] = [readOnly, { ...readOnly, publishedSeq: 3 }, { ...readOnly, readOnly: undefined }];
  globalThis.fetch = (async () => Response.json(replies.shift())) as typeof fetch;
  try {
    const first = await getDocument("a");
    assert.equal(first.ok, true);
    if (first.ok) assert.deepEqual([first.value.seq, first.value.publishedSeq], [0, 0]);
    const second = await getDocument("a");
    assert.equal(second.ok, true);
    if (second.ok) assert.deepEqual([second.value.seq, second.value.publishedSeq], [3, 3]);
    assert.equal((await getDocument("a")).ok, false);
  } finally {
    globalThis.fetch = original;
  }
});

test("library Open resolves markdown to the editor, HTML keeps its viewer, and failures do not enter an editor", async () => {
  const original = globalThis.fetch;
  try {
    for (const [body, status, expected] of [
      [doc, 200, "/edit/a"],
      [{ error: "wrong_kind" }, 409, "/artifact/a"],
      [{ error: "not_found" }, 404, "/artifact/a"],
    ] as const) {
      globalThis.fetch = (async () => Response.json(body, { status })) as typeof fetch;
      let href = "";
      await openArtifact(
        { id: "a", viewerHref: "/artifact/a", kind: "markdown" },
        {
          assign: (url) => {
            href = url;
          },
        },
      );
      assert.equal(href, expected);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test("autosave sends the sequence it read and adopts the sequence the save reports", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls: unknown[] = [];
  const session = new Autosave(
    doc,
    async (text, revision, expectedSeq) => {
      calls.push([text, revision, expectedSeq]);
      return ok("r2", 5);
    },
    () => {},
    () => {},
  );
  try {
    session.change("edited");
    t.mock.timers.tick(AUTOSAVE_MS);
    await flush();
    assert.deepEqual(calls, [["edited", "r1", 4]], "the save carries the sequence that was read");
    assert.equal(session.state.seq, 5, "the save response advances the remembered sequence");
    session.change("edited again");
    t.mock.timers.tick(AUTOSAVE_MS);
    await flush();
    assert.deepEqual(calls[1], ["edited again", "r2", 5], "the next save uses the adopted sequence and revision");
  } finally {
    session.dispose();
  }
});

test("an unpublished tab saves with no revision and adopts the revision its first save created", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls: unknown[] = [];
  const session = new Autosave(
    { ...doc, revisionId: null, revisionNumber: 0, text: "", seq: 0, publishedSeq: 0 },
    async (text, revision, expectedSeq) => {
      calls.push([text, revision, expectedSeq]);
      return { ok: true as const, value: { revisionId: "r1", revisionNumber: 1, seq: 1 } };
    },
    () => {},
    () => {},
  );
  try {
    assert.equal(session.state.revisionId, null, "a freshly created tab has no revision yet");
    session.change("first draft");
    t.mock.timers.tick(AUTOSAVE_MS);
    await flush();
    assert.deepEqual(calls, [["first draft", null, 0]], "the first save names no revision and the sequence it read");
    assert.deepEqual(
      [session.state.revisionId, session.state.revisionNumber, session.state.seq],
      ["r1", 1, 1],
      "the response publishes revision 1 and the editor adopts it",
    );
    assert.deepEqual([session.state.status, session.state.dirty], ["saved", false]);
    session.change("second draft");
    t.mock.timers.tick(AUTOSAVE_MS);
    await flush();
    assert.deepEqual(calls[1], ["second draft", "r1", 1], "the next save guards against the adopted revision");
  } finally {
    session.dispose();
  }
});

test("a conflict keeps the sequence and the local text for the retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const session = new Autosave(
    doc,
    async () => failure("concurrent_edit"),
    () => {},
    () => assert.fail("history must not refresh"),
  );
  try {
    session.change("local text");
    t.mock.timers.tick(AUTOSAVE_MS);
    await flush();
    assert.deepEqual(
      [session.state.status, session.state.text, session.state.seq, session.state.revisionId],
      ["conflict", "local text", 4, "r1"],
      "the conflict path keeps what the person wrote and the position they wrote against",
    );
  } finally {
    session.dispose();
  }
});

test("reload and remote replacement adopt the sequence of the document they read", () => {
  const session = new Autosave(
    doc,
    async () => ok(),
    () => {},
    () => {},
  );
  try {
    session.replace({ ...doc, text: "restored", revisionId: "r9", revisionNumber: 9, seq: 31, publishedSeq: 30 });
    assert.equal(session.state.seq, 31, "the read sequence replaces the old one");
  } finally {
    session.dispose();
  }
});

test("a tab that publishes its first revision arms the comment menu", () => {
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  assert.match(page, /const knownRevisionId = state\.revisionId \?\? tabRevisionId;/);
  assert.match(page, /useArtifactComments\(\{[\s\S]*?revisionId: knownRevisionId/);
  assert.match(page, /<MarkdownComments[\s\S]*?revisionId=\{knownRevisionId\}/);
  assert.match(
    page,
    /const awaitingRevision =[\s\S]*?knownRevisionId === null;/,
    "a collaborative edit without a revision waits for the first flush",
  );
  assert.match(
    page,
    /if \(!awaitingRevision\) return;[\s\S]*?setInterval\([\s\S]*?invalidateQueries\(\{ queryKey: queryKeys\.artifact\.tabs\(initial\.artifactId\) \}\)/,
    "the tab list refreshes until the first flush's revision reaches the comments",
  );
});

test("the page passes the read sequence to the save and the remote sequence to the replacement", () => {
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  assert.match(
    page,
    /\(text: string, revision: string \| null, expectedSeq: number \| undefined\) =>\s*saveDocument\(artifactId, text, revision, expectedSeq, tabId\)/,
  );
  assert.match(page, /seq: remote\.seq/);
  assert.match(page, /seq: result\.value\.seq/);
});

test("a tab-scoped read, save and restore name the tab while the main tab keeps the plain path", async () => {
  const original = globalThis.fetch;
  const calls: { url: string; init: RequestInit }[] = [];
  const replies = [
    doc,
    { revisionId: "r2", revisionNumber: 2 },
    { revisionId: "r3", revisionNumber: 3 },
    doc,
    { revisionId: "r4", revisionNumber: 4 },
  ];
  globalThis.fetch = (async (url, init) => {
    calls.push({ url: String(url), init: init! });
    return Response.json(replies.shift());
  }) as typeof fetch;
  try {
    assert.equal((await getDocument("a", "notes")).ok, true);
    assert.equal((await saveDocument("a", "next", "r1", 4, "notes")).ok, true);
    assert.equal(
      (await restoreRevision({ artifactId: "a", revisionId: "r1", expectedRevisionId: "r2", tabId: "notes" })).ok,
      true,
    );
    assert.equal((await getDocument("a")).ok, true);
    assert.equal((await saveDocument("a", "whole", "r1")).ok, true);
    assert.deepEqual(
      calls.map((c) => [c.url, c.init.method]),
      [
        ["/api/artifacts/a/document?tabId=notes", "GET"],
        ["/api/artifacts/a/document", "PUT"],
        ["/api/artifacts/a/revisions/r1/restore", "POST"],
        ["/api/artifacts/a/document", "GET"],
        ["/api/artifacts/a/document", "PUT"],
      ],
    );
    assert.deepEqual(
      JSON.parse(calls[1]!.init.body as string),
      { text: "next", expectedSeq: 4, tabId: "notes" },
      "a tab-scoped save names the tab beside the sequence it read",
    );
    assert.deepEqual(JSON.parse(calls[2]!.init.body as string), { expectedRevisionId: "r2", tabId: "notes" });
    assert.deepEqual(
      JSON.parse(calls[4]!.init.body as string),
      { text: "whole", expectedRevisionId: "r1" },
      "the main tab sends no tab field, because its absence already names the main document",
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("an unpublished tab reads, saves and restores without a revision guard", async () => {
  const original = globalThis.fetch;
  const calls: { url: string; init: RequestInit }[] = [];
  const unpublished = { ...doc, revisionId: null, revisionNumber: 0, text: "", seq: 0, publishedSeq: 0 };
  const replies = [
    unpublished,
    { revisionId: "r1", revisionNumber: 1, seq: 1 },
    { revisionId: "r2", revisionNumber: 2 },
  ];
  globalThis.fetch = (async (url, init) => {
    calls.push({ url: String(url), init: init! });
    return Response.json(replies.shift());
  }) as typeof fetch;
  try {
    assert.deepEqual(
      await getDocument("a"),
      { ok: true, value: unpublished },
      "a tab that was never published reads as an empty editable document",
    );
    assert.equal((await saveDocument("a", "first", null)).ok, true, "the first save publishes revision 1");
    assert.equal((await restoreRevision({ artifactId: "a", revisionId: "r1", expectedRevisionId: null })).ok, true);
    assert.deepEqual(
      JSON.parse(calls[1]!.init.body as string),
      { text: "first" },
      "a save with no revision never sends a null guard",
    );
    assert.deepEqual(
      JSON.parse(calls[2]!.init.body as string),
      {},
      "a restore with no revision never sends a null guard",
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("the editor read and the save response carry the shared sequence and a read without it is refused", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async () => Response.json(doc)) as typeof fetch;
    assert.deepEqual(await getDocument("a"), { ok: true, value: doc }, "the read keeps its sequence");
    const { seq: _seq, publishedSeq: _publishedSeq, ...withoutSequence } = doc;
    globalThis.fetch = (async () => Response.json(withoutSequence)) as typeof fetch;
    assert.equal((await getDocument("a")).ok, false, "a document served without a sequence cannot be saved against");
    globalThis.fetch = (async () => Response.json({ revisionId: "r2", revisionNumber: 2, seq: 9 })) as typeof fetch;
    assert.deepEqual(await saveDocument("a", "next", "r1", 4), {
      ok: true,
      value: { revisionId: "r2", revisionNumber: 2, seq: 9 },
    });
  } finally {
    globalThis.fetch = original;
  }
});
