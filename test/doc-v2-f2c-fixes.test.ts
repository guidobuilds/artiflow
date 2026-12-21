import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

test("mermaid and math blocks open their source with the cursor on insert and hide the empty error", () => {
  const ui = read("../apps/dashboard/src/doc-v2/doc-v2-specialized-ui.ts");
  const page = read("../apps/dashboard/src/doc-v2/doc-v2-editor-page.tsx");
  const focus = read("../apps/dashboard/src/doc-v2/doc-v2-source-focus.ts");
  assert.match(ui, /docV2FocusSource = openSource/);
  assert.match(ui, /docv2-source-hint/);
  assert.match(ui, /Write Mermaid source to see the diagram\./);
  assert.match(ui, /Write a formula to see the preview\./);
  assert.match(ui, /dom\.addEventListener\("mousedown"/);
  assert.match(focus, /redirectSourceBlockKey/);
  assert.match(focus, /literal|docV2FocusSource/);
  assert.match(page, /focusSourceBlockById\(editor, nodeId\)/);
  assert.match(page, /callbacksRef\.current\.sourceKey = /);
});

test("image dialog moves focus inside, traps Tab and closes on Escape", () => {
  const ui = read("../apps/dashboard/src/doc-v2/doc-v2-image-ui.tsx");
  assert.match(ui, /dialogRef/);
  assert.match(ui, /event\.key === "Escape"/);
  assert.match(ui, /event\.key !== "Tab"/);
  assert.match(ui, /document\.addEventListener\("keydown", onKeyDown, true\)/);
  assert.match(ui, /document\.addEventListener\("focusin", onFocusIn\)/);
  assert.match(ui, /tabIndex=\{-1\}/);
});

test("suggestion groups use readable text labels instead of internal node ids", async () => {
  const { groupDocV2Suggestions } = await import("../packages/domain/src/doc-v2-suggestions.ts");
  const groups = groupDocV2Suggestions(
    [
      {
        id: "s1",
        tabId: "main",
        status: "open",
        category: "text",
        authorId: "u1",
        authorKind: "person",
        surface: "web",
        authorName: "Ada",
        intervention: null,
        members: ["n_bb6f0000000000000000000000000000"],
        sectionNodeId: "n_sec",
        original: [
          {
            nodeId: "n_bb6f0000000000000000000000000000",
            exists: true,
            kind: "paragraph",
            text: "Cantidad total del pedido",
            guard: "g",
          },
        ],
      },
    ],
    "block",
  );
  assert.equal(groups.length, 1);
  assert.equal(groups[0]?.label, "Block “Cantidad total del pedido”");
  assert.equal(groups[0]?.label.includes("n_bb6f"), false);
});

test("suggestions refresh live, mark blocks, hide Accept when diverged and close with Escape returning focus", () => {
  const panel = read("../apps/dashboard/src/doc-v2/doc-v2-suggestions.tsx");
  const page = read("../apps/dashboard/src/doc-v2/doc-v2-editor-page.tsx");
  const marks = read("../apps/dashboard/src/doc-v2/doc-v2-suggestion-marks.ts");
  const css = read("../apps/dashboard/src/styles/globals.css");
  assert.match(panel, /refetchInterval: 3000/);
  assert.match(panel, /refetchOnWindowFocus: true/);
  assert.match(panel, /onEntriesChange\?\.\(suggestionsRef\.current\)/);
  assert.match(panel, /const acceptAvailable = canDecide && !entry\.diverged/);
  assert.match(panel, /Accept is unavailable while the text differs/);
  assert.match(panel, /group\.openSuggestionIds\.some\(\(id\) => byId\.get\(id\)\?\.diverged === true\)/);
  assert.match(panel, /event\.key !== "Escape"/);
  assert.match(panel, /triggerRef\.current\?\.focus\(\)/);
  assert.match(page, /createDocV2SuggestionMarksPlugin/);
  assert.match(page, /onEntriesChange=\{setSuggestionEntries\}/);
  assert.match(marks, /docv2-suggestion-mark/);
  assert.match(marks, /docv2-suggestion-text/);
  assert.match(css, /\.docv2-suggestion-text \{/);
});

test("formulas accept column names and bracketed labels, explain references and show totals in the table", async () => {
  const { normalizeDocV2FormulaInput, docV2FormulaReferenceLines } =
    await import("../apps/dashboard/src/doc-v2/doc-v2-formula-ui.ts");
  const columns = [
    { key: "col_2", label: "Cantidad", headerText: "Cantidad" },
    { key: "col_3", label: "Precio", headerText: "Precio unitario" },
  ];
  assert.equal(normalizeDocV2FormulaInput("Cantidad * Precio", columns), "[col_2] * [col_3]");
  assert.equal(normalizeDocV2FormulaInput("[Cantidad] * 2", columns), "[col_2] * 2");
  assert.equal(normalizeDocV2FormulaInput("ROUND([Precio unitario] / 2, 2)", columns), "ROUND([col_3] / 2, 2)");
  assert.equal(normalizeDocV2FormulaInput("SUM([col_2])", columns), "SUM([col_2])");
  const lines = docV2FormulaReferenceLines(columns);
  assert.deepEqual(lines, ["[col_2] = Cantidad", "[col_3] = Precio (header “Precio unitario”)"]);

  const panel = read("../apps/dashboard/src/doc-v2/doc-v2-table-data-panel.tsx");
  const decorations = read("../apps/dashboard/src/doc-v2/doc-v2-table-decorations.ts");
  assert.match(panel, /normalizeDocV2FormulaInput\(formulaDraft, formulaColumns\)/);
  assert.match(panel, /aria-label="Formula references"/);
  assert.match(panel, /Available functions: SUM, COUNT, AVG, MIN, MAX, ROUND, ABS\./);
  assert.doesNotMatch(panel, /setFormulaDraft\(column\.formula \?\? ""\);\n    \}/);
  assert.match(decorations, /data-table-totals/);
  assert.match(decorations, /data-total-column/);
});

test("comments offer commenting from the selection bar, mark commented text and stop calling own threads unread", () => {
  const page = read("../apps/dashboard/src/doc-v2/doc-v2-editor-page.tsx");
  const comments = read("../apps/dashboard/src/doc-v2/doc-v2-comments.tsx");
  const marks = read("../apps/dashboard/src/doc-v2/doc-v2-comment-marks.ts");
  assert.match(page, /label="Comment"[\s\S]*commentsRef\.current\?\.startDraft\(\)/);
  assert.match(comments, /editor\.registerPlugin\(createDocV2CommentMarksPlugin/);
  assert.match(comments, /writeCommentsVisible\(storage, true\)/);
  assert.match(comments, /thread\.unread === true && currentUserId !== thread\.author\.id \? " · unread" : ""/);
  assert.match(marks, /docv2-comment-mark/);
  assert.match(marks, /Decoration\.inline/);
  assert.match(comments, /event\.key !== "Escape"/);
  assert.match(comments, /setVisible\(false\);\n      writeCommentsVisible\(storage, false\)/);
});

test("presence carries remote cursors and selections and renders them in the document", async () => {
  const { docV2PeoplePresenceOf } = await import("../apps/dashboard/src/doc-v2/doc-v2-presence.ts");
  const people = docV2PeoplePresenceOf(
    new Map<number, unknown>([
      [
        2,
        {
          user: { id: "u2", name: "Ada" },
          docV2: {
            kind: "person",
            surface: "web",
            artifactId: "a1",
            tabId: "main",
            color: "#123456",
            cursor: { nodeId: "n1", offset: 3 },
            selection: { anchorNodeId: "n1", anchorOffset: 0, headNodeId: "n1", headOffset: 3 },
          },
        },
      ],
    ]),
    { artifactId: "a1", tabId: "main", selfConnectionId: 1 },
  ) as {
    cursor?: { nodeId: string; offset: number };
    selection?: { anchorNodeId: string; anchorOffset: number; headNodeId: string; headOffset: number };
  }[];
  assert.deepEqual(people[0]?.cursor, { nodeId: "n1", offset: 3 });
  assert.deepEqual(people[0]?.selection, {
    anchorNodeId: "n1",
    anchorOffset: 0,
    headNodeId: "n1",
    headOffset: 3,
  });

  const page = read("../apps/dashboard/src/doc-v2/doc-v2-editor-page.tsx");
  const client = read("../apps/dashboard/src/doc-v2-sync-client.ts");
  const marks = read("../apps/dashboard/src/doc-v2/doc-v2-presence-marks.ts");
  const ui = read("../apps/dashboard/src/doc-v2/doc-v2-presence-ui.tsx");
  assert.match(client, /setLocalPresence\(/);
  assert.match(page, /createDocV2PresenceMarksPlugin/);
  assert.match(page, /client\.setLocalPresence\(localPresenceAtSelection\(currentEditor\)\)/);
  assert.match(marks, /docv2-remote-cursor/);
  assert.match(marks, /docv2-remote-selection/);
  assert.match(ui, /" · selection"/);
});

test("header presence hides the duplicate save label and the empty MCP session status", () => {
  const ui = read("../apps/dashboard/src/doc-v2/doc-v2-presence-ui.tsx");
  const css = read("../apps/dashboard/src/styles/globals.css");
  assert.match(ui, /data-testid="docv2-presence-save"[\s\S]*hidden/);
  assert.match(ui, /data-testid="docv2-presence-mcp"[\s\S]*hidden=\{mcp === null\}/);
  assert.match(css, /\.docv2-presence-group\[hidden\] \{\s*display: none;/);
});

test("search highlights matches, traverses them and opens with Cmd+F", () => {
  const marks = read("../apps/dashboard/src/doc-v2/doc-v2-search-marks.ts");
  const panel = read("../apps/dashboard/src/doc-v2/doc-v2-side-panel.tsx");
  const page = read("../apps/dashboard/src/doc-v2/doc-v2-editor-page.tsx");
  const css = read("../apps/dashboard/src/styles/globals.css");
  assert.match(marks, /docv2-search-match/);
  assert.match(marks, /is-active/);
  assert.match(panel, /aria-label="Previous match"/);
  assert.match(panel, /aria-label="Next match"/);
  assert.match(panel, /data-testid="docv2-search-position"/);
  assert.match(panel, /searchInputRef/);
  assert.match(page, /event\.key\.toLowerCase\(\) === "f"/);
  assert.match(page, /setSearchFocusSignal\(\(count\) => count \+ 1\)/);
  assert.match(page, /createDocV2SearchMarksPlugin/);
  assert.match(page, /docv2-search-match\.is-active/);
  assert.match(css, /\.docv2-search-match\.is-active \{/);
});

test("Escape closes the side panel and history, returning focus to their toggles", () => {
  const page = read("../apps/dashboard/src/doc-v2/doc-v2-editor-page.tsx");
  const history = read("../apps/dashboard/src/doc-v2/doc-v2-history-panel.tsx");
  assert.match(history, /event\.key !== "Escape"[\s\S]*onClose\(\)/);
  assert.match(history, /panelRef\.current\?\.focus\(\)/);
  assert.match(page, /focusVisibleToggle\("Toggle side panel"\)/);
  assert.match(page, /focusVisibleToggle\("History"\)/);
  assert.match(page, /onClose=\{closeSidePanel\}/);
});

test("mentions open a people search and slash works mid-sentence", () => {
  const page = read("../apps/dashboard/src/doc-v2/doc-v2-editor-page.tsx");
  const ui = read("../apps/dashboard/src/doc-v2/doc-v2-editor-ui.tsx");
  assert.match(page, /listCommentParticipants\(artifactId\)/);
  assert.match(page, /aria-label="Mention people"|DocV2MentionMenu/);
  assert.match(page, /callbacksRef\.current\.openMention/);
  assert.match(page, /event\.key === "@"/);
  assert.match(page, /event\.key === "\/"/);
  assert.equal(
    page.includes('if (textBefore.trim() !== "" || $from.parent.type.name === "codeBlock") return false;'),
    false,
  );
  assert.match(page, /!\/\\s\$\/\.test\(textBefore\)/);
  assert.match(ui, /aria-label="Mention people"/);
  assert.match(ui, /No people match/);
  assert.match(page, /insertMentionPerson/);
});

test("suggesting mode proposes text and paragraph edits instead of changing the document", async () => {
  const { suggestOperationsBetween } = await import("../apps/dashboard/src/doc-v2/doc-v2-suggest-edits.ts");
  const previous = {
    doc: {
      content: [
        { type: "paragraph", attrs: { nodeId: "n1" }, content: [{ type: "text", text: "Old text" }] },
        { type: "paragraph", attrs: { nodeId: "n2" }, content: [{ type: "text", text: "Keep" }] },
      ],
    },
  };
  const next = {
    doc: {
      content: [
        { type: "paragraph", attrs: { nodeId: "n1" }, content: [{ type: "text", text: "New text" }] },
        { type: "paragraph", attrs: { nodeId: "n2" }, content: [{ type: "text", text: "Keep" }] },
        { type: "paragraph", attrs: { nodeId: "n3" }, content: [{ type: "text", text: "Added" }] },
      ],
    },
  };
  const ops = suggestOperationsBetween(previous, next);
  assert.deepEqual(ops, [
    {
      op: "replace_range",
      target: { nodeId: "n1" },
      start: 0,
      end: 8,
      content: [{ type: "text", text: "New text" }],
    },
    {
      op: "insert_nodes",
      parent: "doc",
      index: 2,
      nodes: [{ type: "paragraph", attrs: { nodeId: "n3" }, content: [{ type: "text", text: "Added" }] }],
    },
  ]);
  assert.equal(
    suggestOperationsBetween(previous, {
      doc: { content: [{ type: "paragraph", attrs: { nodeId: "n1" }, content: [{ type: "text", text: "Old text" }] }] },
    })?.[0]?.op,
    "delete_node",
  );

  const page = read("../apps/dashboard/src/doc-v2/doc-v2-editor-page.tsx");
  const ui = read("../apps/dashboard/src/doc-v2/doc-v2-editor-ui.tsx");
  const panel = read("../apps/dashboard/src/doc-v2/doc-v2-suggestions.tsx");
  assert.match(ui, /aria-label="Suggesting"/);
  assert.match(ui, /Suggesting\n\s*<\/button>/);
  assert.match(page, /const canSuggest =/);
  assert.match(page, /const suggestEditableNow =/);
  assert.match(page, /editor\.setEditable\(editorEditableNow\)/);
  assert.match(page, /suggestOperationsBetween\(base, converted\.value\)/);
  assert.match(page, /createDocV2Suggestion\(artifactId, \{ tabId, ops: draft\.ops \}\)/);
  assert.match(panel, /export async function createDocV2Suggestion/);
  assert.match(panel, /\/doc-v2\/suggestions`/);
});
