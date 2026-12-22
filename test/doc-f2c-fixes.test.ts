import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createServer } from "vite";

import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const suggestionsServer = await createServer({
  configFile,
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});
type Rendered = ComponentType<Record<string, unknown>>;
let suggestionsModule: Record<string, unknown>;
let tooltipModule: Record<string, unknown>;
try {
  suggestionsModule = await suggestionsServer.ssrLoadModule("/src/document/doc-suggestions.tsx");
  tooltipModule = await suggestionsServer.ssrLoadModule("/src/components/ui/tooltip.tsx");
} catch (error) {
  await suggestionsServer.close();
  throw error;
}
after(async () => {
  await suggestionsServer.close();
});
const DocSuggestions = suggestionsModule.DocSuggestions as Rendered;
const TooltipProvider = tooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;

const suggestionsQuery = (role: ArtifactAccess, locked: boolean) => {
  const client = new QueryClient();
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        TooltipProvider,
        null,
        createElement(DocSuggestions, {
          artifactId: "artifact-1",
          tabId: "main",
          role,
          locked,
          currentUserId: "user-1",
        }),
      ),
    ),
  );
  const queries = client.getQueryCache().getAll();
  assert.equal(queries.length, 1, `${role}${locked ? " locked" : ""} registers the suggestions query once`);
  const query = queries[0];
  assert.ok(query, "the suggestions query is registered");
  return query;
};

type SuggestionsObserverOptions = {
  readonly enabled: unknown;
  readonly refetchOnWindowFocus: unknown;
  readonly refetchInterval: (query: ReturnType<typeof suggestionsQuery>) => number | false | undefined;
};

const isPollingInterval = (value: unknown): value is SuggestionsObserverOptions["refetchInterval"] =>
  typeof value === "function";

const observerOptionsOf = (query: ReturnType<typeof suggestionsQuery>): SuggestionsObserverOptions => {
  const { options } = query;
  assert.ok(
    "enabled" in options && "refetchOnWindowFocus" in options && "refetchInterval" in options,
    "the suggestions query keeps its observer options",
  );
  const interval = options.refetchInterval;
  assert.ok(isPollingInterval(interval), "suggestions polling follows the query state");
  return {
    enabled: options.enabled,
    refetchOnWindowFocus: options.refetchOnWindowFocus,
    refetchInterval: interval,
  };
};

const pollingIntervalWhen = (
  query: ReturnType<typeof suggestionsQuery>,
  status: "pending" | "error" | "success",
): number | false | undefined => {
  const { refetchInterval } = observerOptionsOf(query);
  query.setState({ status });
  return refetchInterval(query);
};

test("mermaid and math blocks open their source with the cursor on insert and hide the empty error", () => {
  const ui = read("../apps/dashboard/src/document/doc-specialized-ui.ts");
  const page = read("../apps/dashboard/src/document/doc-editor-page.tsx");
  const focus = read("../apps/dashboard/src/document/doc-source-focus.ts");
  assert.match(ui, /docFocusSource = openSource/);
  assert.match(ui, /doc-source-hint/);
  assert.match(ui, /Write Mermaid source to see the diagram\./);
  assert.match(ui, /Write a formula to see the preview\./);
  assert.match(ui, /dom\.addEventListener\("mousedown"/);
  assert.match(focus, /redirectSourceBlockKey/);
  assert.match(focus, /literal|docFocusSource/);
  assert.match(page, /focusSourceBlockById\(editor, nodeId\)/);
  assert.match(page, /callbacksRef\.current\.sourceKey = /);
});

test("image dialog moves focus inside, traps Tab and closes on Escape", () => {
  const ui = read("../apps/dashboard/src/document/doc-image-ui.tsx");
  assert.match(ui, /dialogRef/);
  assert.match(ui, /event\.key === "Escape"/);
  assert.match(ui, /event\.key !== "Tab"/);
  assert.match(ui, /document\.addEventListener\("keydown", onKeyDown, true\)/);
  assert.match(ui, /document\.addEventListener\("focusin", onFocusIn\)/);
  assert.match(ui, /tabIndex=\{-1\}/);
});

test("suggestion groups use readable text labels instead of internal node ids", async () => {
  const { groupDocSuggestions } = await import("../packages/domain/src/doc/doc-suggestions.ts");
  const groups = groupDocSuggestions(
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
  const panel = read("../apps/dashboard/src/document/doc-suggestions.tsx");
  const page = read("../apps/dashboard/src/document/doc-editor-page.tsx");
  const marks = read("../apps/dashboard/src/document/doc-suggestion-marks.ts");
  const css = read("../apps/dashboard/src/styles/globals.css");
  for (const role of ["owner", "editor", "commenter"] as const) {
    const query = suggestionsQuery(role, false);
    const options = observerOptionsOf(query);
    assert.equal(options.enabled, true, `${role} polls the suggestions list`);
    assert.equal(options.refetchOnWindowFocus, true, `${role} refreshes suggestions when the window regains focus`);
    assert.equal(pollingIntervalWhen(query, "pending"), 3000, `${role} polls every 3000ms while enabled`);
    assert.equal(pollingIntervalWhen(query, "success"), 3000, `${role} keeps polling every 3000ms while healthy`);
    assert.equal(pollingIntervalWhen(query, "error"), false, `${role} stops polling after an error`);
  }
  const reader = suggestionsQuery("reader", false);
  const readerOptions = observerOptionsOf(reader);
  assert.equal(readerOptions.enabled, false, "readers never query the suggestions list");
  assert.equal(readerOptions.refetchOnWindowFocus, false, "readers do not refresh suggestions on focus");
  assert.equal(pollingIntervalWhen(reader, "success"), false, "readers never poll the suggestions list");
  assert.equal(pollingIntervalWhen(reader, "error"), false, "readers stay idle after an error");
  const locked = suggestionsQuery("owner", true);
  const lockedOptions = observerOptionsOf(locked);
  assert.equal(lockedOptions.enabled, false, "a lock stops querying the suggestions list");
  assert.equal(lockedOptions.refetchOnWindowFocus, false, "a lock stops focus refreshes");
  assert.equal(pollingIntervalWhen(locked, "success"), false, "a lock stops polling even with permission");
  assert.equal(pollingIntervalWhen(locked, "error"), false, "a lock keeps polling off after an error");
  assert.match(panel, /onEntriesChange\?\.\(suggestionsRef\.current\)/);
  assert.match(panel, /const acceptAvailable = canDecide && !entry\.diverged/);
  assert.match(panel, /Accept is unavailable while the text differs/);
  assert.match(panel, /group\.openSuggestionIds\.some\(\(id\) => byId\.get\(id\)\?\.diverged === true\)/);
  assert.match(panel, /event\.key !== "Escape"/);
  assert.match(panel, /triggerRef\.current\?\.focus\(\)/);
  assert.match(page, /createDocSuggestionMarksPlugin/);
  assert.match(page, /onEntriesChange=\{setSuggestionEntries\}/);
  assert.match(marks, /doc-suggestion-mark/);
  assert.match(marks, /doc-suggestion-text/);
  assert.match(css, /\.doc-suggestion-text \{/);
});

test("formulas accept column names and bracketed labels, explain references and show totals in the table", async () => {
  const { normalizeDocFormulaInput, docFormulaReferenceLines } =
    await import("../apps/dashboard/src/document/doc-formula-ui.ts");
  const columns = [
    { key: "col_2", label: "Cantidad", headerText: "Cantidad" },
    { key: "col_3", label: "Precio", headerText: "Precio unitario" },
  ];
  assert.equal(normalizeDocFormulaInput("Cantidad * Precio", columns), "[col_2] * [col_3]");
  assert.equal(normalizeDocFormulaInput("[Cantidad] * 2", columns), "[col_2] * 2");
  assert.equal(normalizeDocFormulaInput("ROUND([Precio unitario] / 2, 2)", columns), "ROUND([col_3] / 2, 2)");
  assert.equal(normalizeDocFormulaInput("SUM([col_2])", columns), "SUM([col_2])");
  const lines = docFormulaReferenceLines(columns);
  assert.deepEqual(lines, ["[col_2] = Cantidad", "[col_3] = Precio (header “Precio unitario”)"]);

  const panel = read("../apps/dashboard/src/document/doc-table-data-panel.tsx");
  const decorations = read("../apps/dashboard/src/document/doc-table-decorations.ts");
  assert.match(panel, /normalizeDocFormulaInput\(formulaDraft, formulaColumns\)/);
  assert.match(panel, /aria-label="Formula references"/);
  assert.match(panel, /Available functions: SUM, COUNT, AVG, MIN, MAX, ROUND, ABS\./);
  assert.doesNotMatch(panel, /setFormulaDraft\(column\.formula \?\? ""\);\n    \}/);
  assert.match(decorations, /data-table-totals/);
  assert.match(decorations, /data-total-column/);
});

test("comments offer commenting from the selection bar, mark commented text and stop calling own threads unread", () => {
  const page = read("../apps/dashboard/src/document/doc-editor-page.tsx");
  const comments = read("../apps/dashboard/src/document/doc-comments.tsx");
  const marks = read("../apps/dashboard/src/document/doc-comment-marks.ts");
  assert.match(page, /label="Comment"[\s\S]*commentsRef\.current\?\.startDraft\(\)/);
  assert.match(comments, /editor\.registerPlugin\(createDocCommentMarksPlugin/);
  assert.match(comments, /writeCommentsVisible\(storage, true\)/);
  assert.match(comments, /thread\.unread === true && currentUserId !== thread\.author\.id \? " · unread" : ""/);
  assert.match(marks, /doc-comment-mark/);
  assert.match(marks, /Decoration\.inline/);
  assert.match(comments, /event\.key !== "Escape"/);
  assert.match(comments, /setVisible\(false\);\n      writeCommentsVisible\(storage, false\)/);
});

test("presence carries remote cursors and selections and renders them in the document", async () => {
  const { docPeoplePresenceOf } = await import("../apps/dashboard/src/document/doc-presence.ts");
  const people = docPeoplePresenceOf(
    new Map<number, unknown>([
      [
        2,
        {
          user: { id: "u2", name: "Ada" },
          doc: {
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

  const page = read("../apps/dashboard/src/document/doc-editor-page.tsx");
  const client = read("../apps/dashboard/src/doc-sync-client.ts");
  const marks = read("../apps/dashboard/src/document/doc-presence-marks.ts");
  const ui = read("../apps/dashboard/src/document/doc-presence-ui.tsx");
  assert.match(client, /setLocalPresence\(/);
  assert.match(page, /createDocPresenceMarksPlugin/);
  assert.match(page, /client\.setLocalPresence\(localPresenceAtSelection\(currentEditor\)\)/);
  assert.match(marks, /doc-remote-cursor/);
  assert.match(marks, /doc-remote-selection/);
  assert.match(ui, /" · selection"/);
});

test("header presence hides the duplicate save label and the empty MCP session status", () => {
  const ui = read("../apps/dashboard/src/document/doc-presence-ui.tsx");
  const css = read("../apps/dashboard/src/styles/globals.css");
  assert.match(ui, /data-testid="doc-presence-save"[\s\S]*hidden/);
  assert.match(ui, /data-testid="doc-presence-mcp"[\s\S]*hidden=\{mcp === null\}/);
  assert.match(css, /\.doc-presence-group\[hidden\] \{\s*display: none;/);
});

test("search highlights matches, traverses them and opens with Cmd+F", () => {
  const marks = read("../apps/dashboard/src/document/doc-search-marks.ts");
  const panel = read("../apps/dashboard/src/document/doc-side-panel.tsx");
  const page = read("../apps/dashboard/src/document/doc-editor-page.tsx");
  const css = read("../apps/dashboard/src/styles/globals.css");
  assert.match(marks, /doc-search-match/);
  assert.match(marks, /is-active/);
  assert.match(panel, /aria-label="Previous match"/);
  assert.match(panel, /aria-label="Next match"/);
  assert.match(panel, /data-testid="doc-search-position"/);
  assert.match(panel, /searchInputRef/);
  assert.match(page, /event\.key\.toLowerCase\(\) === "f"/);
  assert.match(page, /setSearchFocusSignal\(\(count\) => count \+ 1\)/);
  assert.match(page, /createDocSearchMarksPlugin/);
  assert.match(page, /doc-search-match\.is-active/);
  assert.match(css, /\.doc-search-match\.is-active \{/);
});

test("Escape closes the floating outline, find box and history, returning focus to their toggles", () => {
  const page = read("../apps/dashboard/src/document/doc-editor-page.tsx");
  const history = read("../apps/dashboard/src/document/doc-history-panel.tsx");
  const find = read("../apps/dashboard/src/document/doc-side-panel.tsx");
  assert.match(history, /event\.key !== "Escape"[\s\S]*onClose\(\)/);
  assert.match(history, /panelRef\.current\?\.focus\(\)/);
  assert.match(page, /focusVisibleToggle\("Show outline"\)/);
  assert.match(page, /focusVisibleToggle\("History"\)/);
  assert.match(page, /onClose=\{closeFind\}/);
  assert.match(find, /aria-label="Close find"/);
});

test("mentions open a people search and slash works mid-sentence", () => {
  const page = read("../apps/dashboard/src/document/doc-editor-page.tsx");
  const ui = read("../apps/dashboard/src/document/doc-editor-ui.tsx");
  assert.match(page, /listCommentParticipants\(artifactId\)/);
  assert.match(page, /aria-label="Mention people"|DocMentionMenu/);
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
  const { suggestOperationsBetween } = await import("../apps/dashboard/src/document/doc-suggest-edits.ts");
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

  const page = read("../apps/dashboard/src/document/doc-editor-page.tsx");
  const ui = read("../apps/dashboard/src/document/doc-editor-ui.tsx");
  const panel = read("../apps/dashboard/src/document/doc-suggestions.tsx");
  assert.match(ui, /Edits become suggestions/);
  assert.match(ui, /Edit document directly/);
  assert.match(ui, /Read or print final document/);
  assert.match(page, /<DocModeSelector/);
  assert.match(page, /const canSuggest =/);
  assert.match(page, /const suggestEditableNow =/);
  assert.match(page, /editor\.setEditable\(editorEditableNow\)/);
  assert.match(page, /suggestOperationsBetween\(base, converted\.value\)/);
  assert.match(page, /createDocSuggestion\(artifactId, \{ tabId, ops: draft\.ops \}\)/);
  assert.match(panel, /export async function createDocSuggestion/);
  assert.match(panel, /\/document\/suggestions`/);
});
