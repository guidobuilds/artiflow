import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const server = await createServer({
  configFile,
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});

let navModule: Record<string, unknown>;
let tabsModule: Record<string, unknown>;
let tooltipModule: Record<string, unknown>;
try {
  navModule = await server.ssrLoadModule("/src/components/chrome/nav-dock.tsx");
  tabsModule = await server.ssrLoadModule("/src/components/editor/document-tabs.tsx");
  tooltipModule = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
} catch (error) {
  await server.close();
  throw error;
}

after(async () => {
  await server.close();
});

const NavDock = navModule.NavDock as ComponentType<Record<string, unknown>>;
const navRowsFocusActive = navModule.navRowsFocusActive as (input: {
  open: boolean;
  openedByButton: boolean;
  pendingRenameId: string | null;
  focusRequest: { target: string; serial: number } | null;
  appliedFocusSerial: number | null;
}) => boolean;
const tabsStartOpen = tabsModule.tabsStartOpen as (
  remembered: boolean,
  narrow: boolean,
  pendingRename: boolean,
) => boolean;
const tabsPersistOpen = tabsModule.tabsPersistOpen as (narrow: boolean) => boolean;
const focusAfterDeletingTab = tabsModule.focusAfterDeletingTab as (open: boolean) => string;
const dialogCloseFocus = tabsModule.dialogCloseFocus as (outcome: string, open: boolean) => string;
const rememberTabFocusOnMount = tabsModule.rememberTabFocusOnMount as (target: string) => void;
const peekPendingTabFocus = tabsModule.peekPendingTabFocus as () => string | null;
const consumePendingTabFocus = tabsModule.consumePendingTabFocus as () => string | null;
const TooltipProvider = tooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;

const read = (path: string) => readFileSync(new URL(`../apps/dashboard/src/${path}`, import.meta.url), "utf8");

const dockMarkup = (patch: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(NavDock, {
        buttonLabel: "Tabs",
        buttonIcon: "doc",
        label: "Document tabs",
        items: [
          { id: "main", name: "Main", icon: "doc" },
          { id: "notes", name: "Notes", icon: "doc" },
        ],
        activeId: "main",
        open: true,
        onOpenChange: () => {},
        onSelect: () => {},
        ...patch,
      }),
    ),
  );

test("the list starts closed on a narrow view even if it was remembered open", () => {
  assert.equal(tabsStartOpen(true, true, false), false);
  assert.equal(tabsStartOpen(false, true, false), false);
  assert.equal(tabsStartOpen(true, true, true), true, "the name field shows right after Add tab");
  assert.equal(tabsStartOpen(false, true, true), true);
  assert.equal(tabsStartOpen(true, false, false), true, "a wide view remembers it");
  assert.equal(tabsStartOpen(false, false, false), false);
  assert.equal(tabsStartOpen(false, false, true), true);
  assert.equal(tabsStartOpen(true, false, true), true);
});

test("only the wide view remembers whether the list is open", () => {
  assert.equal(tabsPersistOpen(true), false);
  assert.equal(tabsPersistOpen(false), true);
  const page = read("components/editor/document-tabs.tsx");
  assert.match(page, /narrow: narrowPanelViewport\(\)/);
  assert.match(page, /remembered: readOpen\(\)/);
  assert.match(page, /tabsStartOpen\(initial\.remembered, initial\.narrow, initial\.pendingRenameId !== null\)/);
  assert.match(page, /if \(tabsPersistOpen\(narrowPanelViewport\(\)\)\) writeOpen\(next\);/);
  assert.match(page, /if \(tabsPersistOpen\(initial\.narrow\)\) writeOpen\(true\);/);
  assert.doesNotMatch(page, /useState\(\(\) => readOpen\(\) \|\| pendingRenameId !== null\)/);
});

test("the rename request is consumed once by Enter, Esc or blur", () => {
  const rows = read("components/chrome/nav-dock.tsx");
  const page = read("components/editor/document-tabs.tsx");
  const rename = rows.slice(rows.indexOf("function NavRename("), rows.indexOf("export function NavRows("));
  assert.match(rename, /useDismissLayer\(true, \(\) => settle\(null\), level\)/, "Esc ends the field");
  assert.match(rename, /onBlur=\{\(\) => settle\(value\)\}/, "blur ends the field");
  assert.match(rename, /if \(event\.key !== "Enter"\) return;[\s\S]*?settle\(value\)/, "Enter ends the field");
  assert.match(
    rows,
    /if \(pendingRenameId !== null\) onPendingRenameDone\?\.\(\);/,
    "closing the field clears the request",
  );
  assert.match(page, /onPendingRenameDone=\{\(\) => setPendingRenameId\(null\)\}/, "the owner clears it");
  assert.match(
    page,
    /const \[pendingRenameId, setPendingRenameId\] = useState<string \| null>\(initial\.pendingRenameId\)/,
  );
  assert.match(page, /if \(!next\) setPendingRenameId\(null\);/, "closing the list also finishes a pending request");
  assert.equal(rows.includes("pendingRenameId !== null && !open"), false, "the dock never reopens itself");
  assert.equal(rows.includes("onOpenChange(true)"), false, "no effect forces the dock open");
  assert.match(rows, /pendingRenameId=\{pendingRenameId\}/);
});

test("the tab list takes the focus on load only when a request asks for it, not because it is open", () => {
  const idle = {
    open: true,
    openedByButton: false,
    pendingRenameId: null,
    focusRequest: null,
    appliedFocusSerial: null,
  };
  assert.equal(navRowsFocusActive(idle), false, "a remembered open list leaves the focus where the browser left it");
  assert.equal(navRowsFocusActive({ ...idle, open: false }), false, "a closed list takes no focus");
  assert.equal(
    navRowsFocusActive({ ...idle, openedByButton: true }),
    true,
    "the button opens the list onto the active row",
  );
  assert.equal(
    navRowsFocusActive({ ...idle, pendingRenameId: "notes" }),
    false,
    "after Add tab the name field takes the focus",
  );
  assert.equal(
    navRowsFocusActive({ ...idle, openedByButton: true, pendingRenameId: "notes" }),
    false,
    "the name field wins over the button too",
  );
  const deletingRow = { target: "active-row", serial: 1 };
  assert.equal(
    navRowsFocusActive({ ...idle, focusRequest: deletingRow }),
    true,
    "after deleting the active tab the request focuses the active row",
  );
  assert.equal(
    navRowsFocusActive({ ...idle, focusRequest: { target: "button", serial: 1 } }),
    false,
    "a request for the Tabs button leaves the rows alone",
  );
  assert.equal(
    navRowsFocusActive({ ...idle, openedByButton: true, focusRequest: { target: "button", serial: 2 } }),
    false,
    "the pending request wins over the button that opened it",
  );
  assert.equal(
    navRowsFocusActive({
      ...idle,
      openedByButton: true,
      focusRequest: { target: "button", serial: 1 },
      appliedFocusSerial: 1,
    }),
    true,
    "once applied, a request for the button no longer blocks opening by the person",
  );
  assert.equal(
    navRowsFocusActive({
      ...idle,
      focusRequest: { target: "button", serial: 1 },
      appliedFocusSerial: 1,
    }),
    false,
    "a request already applied does not focus the rows again",
  );
  const rows = read("components/chrome/nav-dock.tsx");
  assert.match(
    rows,
    /focusActive=\{navRowsFocusActive\(\{/,
    "the dock asks the decision instead of focusing on every mount",
  );
  assert.match(rows, /appliedFocusSerial,/, "the decision knows which focus request was already applied");
  assert.equal(/\n\s+focusActive\n/.test(rows), false, "the rows are never told to focus unconditionally");
});

test("the list closes after adding a tab and does not reopen with the name field", () => {
  const page = read("components/editor/document-tabs.tsx");
  const rows = read("components/chrome/nav-dock.tsx");
  assert.match(page, /rememberRenameRequest\(draft\.tabId\);/);
  assert.match(page, /const create = async \(\) => \{/);
  assert.match(page, /onAfterSelect=\{\(\) => \{\s*if \(narrowPanelViewport\(\)\) changeOpen\(false\);\s*\}\}/);
  assert.match(page, /onOpenChange=\{changeOpen\}/);
  assert.match(
    rows,
    /const toggle = \(\) => \{\s*setOpenedByButton\(!open\);\s*onOpenChange\(!open\);\s*\}/,
    "pressing Tabs toggles the list and marks that the person opened it",
  );
  assert.match(rows, /onClick: toggle,/);
  assert.match(rows, /if \(!open\) setOpenedByButton\(false\);/, "closing the list forgets who opened it");
  const open = dockMarkup({ open: true, pendingRenameId: "notes" });
  assert.match(open, /aria-label="Name"/, "the name field is active for the pending request");
  const closed = dockMarkup({ open: false, pendingRenameId: "notes" });
  assert.equal(closed.includes('role="listbox"'), false, "a closed dock never renders the name field by itself");
  assert.match(closed, /aria-expanded="false"/);
  const afterClear = dockMarkup({ open: false, pendingRenameId: null });
  assert.equal(afterClear.includes('role="listbox"'), false);
});

test("after deleting a tab focus goes to the active row or the Tabs button", () => {
  assert.equal(focusAfterDeletingTab(true), "active-row");
  assert.equal(focusAfterDeletingTab(false), "tabs-button");
  assert.equal(dialogCloseFocus("deleted", true), "active-row");
  assert.equal(dialogCloseFocus("deleted", false), "tabs-button");
  rememberTabFocusOnMount("tabs-button");
  assert.equal(peekPendingTabFocus(), "tabs-button");
  assert.equal(peekPendingTabFocus(), "tabs-button", "peeking is safe to repeat across renders");
  assert.equal(consumePendingTabFocus(), "tabs-button");
  assert.equal(peekPendingTabFocus(), null, "the pending focus is used once");
  const page2 = read("components/editor/document-tabs.tsx");
  assert.match(page2, /focus: peekPendingTabFocus\(\)/);
  assert.match(page2, /consumePendingTabFocus\(\);/);
  const page = read("components/editor/document-tabs.tsx");
  const nav = read("components/chrome/nav-dock.tsx");
  assert.match(page, /if \(deleteActive\.current\) return;/);
  assert.match(page, /requestNavFocus\(target\);/);
  assert.match(page, /requestNavFocus\(focusAfterDeletingTab\(open\)\);/);
  assert.match(
    page,
    /rememberTabFocusOnMount\(\s*focusAfterDeletingTab\(tabsStartOpen\(readOpen\(\), narrowPanelViewport\(\), false\)\),?\s*\);/,
    "deleting the active tab remembers where the remounted dock should focus",
  );
  assert.match(nav, /if \(open && focusRequest\.target === "active-row"\) \{/);
  assert.match(nav, /document\.getElementById\(listId\)/);
  assert.match(nav, /\[role="option"\]\[aria-selected="true"\]/);
  assert.match(nav, /buttonRef\.current\?\.focus\(\{ preventScroll: true \}\);/);
  assert.match(page, /deleteReturnFocus\.current = returnFocus;/);
  assert.match(
    page,
    /if \(element !== null && element\.isConnected\) \{\s*element\.focus\(\{ preventScroll: true \}\);/,
  );
});

test("cancelling the delete dialog returns focus to the Actions button of that row", () => {
  assert.equal(dialogCloseFocus("cancelled", true), "return-focus");
  assert.equal(dialogCloseFocus("cancelled", false), "return-focus");
  const page = read("components/editor/document-tabs.tsx");
  const rows = read("components/chrome/nav-dock.tsx");
  assert.match(
    rows,
    /onSelect=\{\(\) => onDelete\(item\.id, moreButtons\.current\.get\(item\.id\) \?\? null\)\}/,
    "the row menu hands its Actions button back on delete",
  );
  assert.match(rows, /moreButtons\.current\.set\(item\.id, node\)/);
  assert.match(page, /onDelete=\{\(tabId, returnFocus\) => \{/);
  assert.match(page, /deleteReturnFocus\.current = returnFocus;/);
  assert.match(page, /deleteOutcome\.current = "cancelled";/);
  assert.match(
    page,
    /onCloseAutoFocus=\{\(event\) => \{\s*event\.preventDefault\(\);\s*onClosed\(\);\s*\}\}/,
    "the dialog hands focus back instead of letting it fall to body",
  );
  assert.match(page, /onClosed=\{handleDialogClosed\}/);
});
