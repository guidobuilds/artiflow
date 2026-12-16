import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

import { artifactControlsOf, type ArtifactControlsInput } from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";

import {
  documentBarItems,
  ONE_MOMENT_REASON,
  SELECT_TEXT_REASON,
  type DocumentBarItem,
} from "../apps/dashboard/src/components/editor/document-bar-items.ts";
import { artifactRoleOf } from "../apps/dashboard/src/editor-api.ts";
import { Autosave } from "../apps/dashboard/src/editor-autosave.ts";
import {
  editorRoleOffersEditing,
  editRefusedOf,
  permissionRefusedOf,
  permissionRereadOnce,
} from "../apps/dashboard/src/revisions/editor-revisions.ts";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const server = await createServer({
  configFile,
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});

let barModule: Record<string, unknown>;
let dockModule: Record<string, unknown>;
let selectionModule: Record<string, unknown>;
let statusModule: Record<string, unknown>;
let tooltipModule: Record<string, unknown>;
try {
  barModule = await server.ssrLoadModule("/src/components/editor/document-bar.tsx");
  dockModule = await server.ssrLoadModule("/src/components/chrome/nav-dock.tsx");
  selectionModule = await server.ssrLoadModule("/src/components/editor/selection-menu.tsx");
  statusModule = await server.ssrLoadModule("/src/artifact-status.ts");
  tooltipModule = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
} catch (error) {
  await server.close();
  throw error;
}

after(async () => {
  await server.close();
});

const DocumentBar = barModule.DocumentBar as ComponentType<Record<string, unknown>>;
const NavDock = dockModule.NavDock as ComponentType<Record<string, unknown>>;
const SelectionMenu = selectionModule.SelectionMenu as ComponentType<Record<string, unknown>>;
const documentStatus = statusModule.documentStatus as (input: Record<string, unknown>) => {
  title: string;
  text: string;
  state: string;
  opensItself: boolean;
};
const TooltipProvider = tooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;

const read = (path: string) => readFileSync(new URL(`../apps/dashboard/src/${path}`, import.meta.url), "utf8");

const detailOf = (access: ArtifactAccess, canEdit: boolean): Parameters<typeof artifactRoleOf>[0] => ({
  id: "artifact-1",
  revision: null,
  canEdit,
  capabilities: { share: access === "owner", delete: false },
  access,
});

const controlsFor = (access: ArtifactAccess, phase: ArtifactControlsInput["phase"] = "ready") =>
  artifactControlsOf({
    access,
    artifact: "markdown",
    entry: "app",
    phase,
    playing: false,
    agentWorking: false,
    step: null,
    fixedWidth: false,
  });

const itemIds = (items: readonly DocumentBarItem[]) =>
  items.map((item) => (item.type === "separator" ? `separator:${item.id}` : item.id));

const controlOf = (items: readonly DocumentBarItem[], id: string) => {
  const found = items.find((item) => item.id === id);
  return found?.type === "action" ? found.control : null;
};

const hasLabel = (html: string, label: string) => html.includes(`aria-label="${label}"`);

const barMarkup = (access: ArtifactAccess, editRefused: boolean, hasSelection: boolean) =>
  renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(DocumentBar, {
        editor: null,
        controls: controlsFor(access),
        blockLabel: "Text",
        active: {},
        suggestionsOpen: false,
        suggestionCount: 0,
        hasSelection,
        editRefused,
        onToggleSuggestions: () => {},
        onComment: () => {},
      }),
    ),
  );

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
        onRename: () => {},
        onMove: () => {},
        onDelete: () => {},
        ...patch,
      }),
    ),
  );

const withdrawnStatus = (role: ArtifactAccess, unsavedEdits: boolean) =>
  documentStatus({
    role,
    loading: false,
    withdrawn: true,
    unsavedEdits,
    conflict: false,
    failure: null,
    offline: false,
    newerVersion: null,
    liveEditingOff: null,
    saving: false,
    oldVersion: null,
    agent: null,
  });

test("an editor turned viewer gets only Suggestions in the bar, no tab actions and the same withdrawn notice", () => {
  const role = artifactRoleOf(detailOf("reader", false));
  assert.equal(role, "reader");
  assert.equal(editorRoleOffersEditing(role), false);
  const editRefused = editRefusedOf({ status: "readonly", code: "forbidden" }, role);
  assert.equal(editRefused, false, "the refusal no longer greys the viewer bar");
  const controls = controlsFor(role);
  const items = documentBarItems({
    controls,
    blockLabel: "Text",
    active: {},
    suggestionsOpen: false,
    suggestionCount: 0,
    hasSelection: true,
    editRefused,
  });
  assert.deepEqual(itemIds(items), ["suggestions"]);
  assert.equal(
    items.some((item) => item.type === "separator"),
    false,
    "the viewer bar has no loose separators",
  );
  const bar = barMarkup(role, editRefused, true);
  assert.equal(hasLabel(bar, "Suggestions"), true);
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
    "Add comment",
  ]) {
    assert.equal(hasLabel(bar, label), false, `the viewer bar hides ${label}`);
  }
  assert.equal(bar.includes("w-px"), false, "the viewer bar draws no separator");
  assert.equal(controls.addPage.kind, "absent", "a viewer cannot add tabs");
  const tabs = dockMarkup({ readOnly: true, createLabel: "Add tab" });
  assert.equal(tabs.includes(">Add tab<"), false, "no Add tab for a viewer");
  assert.equal(tabs.includes("Actions for"), false, "no row actions for a viewer");
  assert.equal(tabs.includes("Main"), true);
  for (const name of ["rename", "delete", "share"] as const) {
    assert.equal(controls[name].kind, "absent", `the viewer title menu has no ${name}`);
  }
  assert.equal(controls.copyLink.kind, "enabled");
  const editorStatus = withdrawnStatus("editor", true);
  const readerStatus = withdrawnStatus(role, true);
  assert.equal(readerStatus.title, "You can no longer edit");
  assert.equal(readerStatus.text, editorStatus.text);
  assert.equal(readerStatus.state, editorStatus.state);
  assert.equal(readerStatus.opensItself, true);
  assert.equal(controls.status.kind, "enabled", "the status button stays in the top bar");
});

test("an editor turned commenter keeps Suggestions and Add comment, no editing tools and offers Comment on this", () => {
  const role = artifactRoleOf(detailOf("commenter", false));
  assert.equal(role, "commenter");
  assert.equal(editorRoleOffersEditing(role), false);
  const editRefused = editRefusedOf({ status: "readonly", code: "forbidden" }, role);
  assert.equal(editRefused, false);
  const controls = controlsFor(role);
  const items = documentBarItems({
    controls,
    blockLabel: "Text",
    active: {},
    suggestionsOpen: false,
    suggestionCount: 0,
    hasSelection: true,
    editRefused,
  });
  assert.deepEqual(itemIds(items), ["suggestions", "comment"]);
  assert.equal(
    items.some((item) => item.type === "separator"),
    false,
    "the commenter bar has no loose separators",
  );
  assert.deepEqual(controlOf(items, "comment"), { kind: "enabled" }, "Add comment works with a selection");
  const noSelection = documentBarItems({
    controls,
    blockLabel: "Text",
    active: {},
    suggestionsOpen: false,
    suggestionCount: 0,
    hasSelection: false,
    editRefused,
  });
  assert.deepEqual(controlOf(noSelection, "comment"), { kind: "blocked", reason: SELECT_TEXT_REASON });
  const bar = barMarkup(role, editRefused, true);
  assert.equal(hasLabel(bar, "Suggestions"), true);
  assert.equal(hasLabel(bar, "Add comment"), true);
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
  ]) {
    assert.equal(hasLabel(bar, label), false, `the commenter bar hides ${label}`);
  }
  assert.equal(bar.includes("w-px"), false, "the commenter bar draws no separator");
  const menu = renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(SelectionMenu, {
        editor: {},
        active: null,
        canComment: true,
        canFormat: false,
        onComment: () => {},
      }),
    ),
  );
  assert.equal(hasLabel(menu, "Comment on this"), true, "selecting text offers Comment on this");
  for (const label of ["Bold", "Italic", "Strikethrough", "Code", "Link"]) {
    assert.equal(hasLabel(menu, label), false, `the commenter selection menu hides ${label}`);
  }
  assert.equal(menu.includes("w-px"), false, "the commenter selection menu draws no separator");
  assert.equal(controls.addPage.kind, "absent", "a commenter cannot add tabs");
  const tabs = dockMarkup({ readOnly: true, createLabel: "Add tab" });
  assert.equal(tabs.includes(">Add tab<"), false, "no Add tab for a commenter");
  assert.equal(tabs.includes("Actions for"), false, "no row actions for a commenter");
  for (const name of ["rename", "delete", "share"] as const) {
    assert.equal(controls[name].kind, "absent", `the commenter title menu has no ${name}`);
  }
  const editorStatus = withdrawnStatus("editor", true);
  const commenterStatus = withdrawnStatus(role, true);
  assert.equal(commenterStatus.title, "You can no longer edit");
  assert.equal(commenterStatus.text, editorStatus.text);
  assert.equal(commenterStatus.opensItself, true);
  assert.equal(controls.status.kind, "enabled", "the status button stays in the top bar");
  const page = read("EditorPage.tsx");
  assert.match(page, /const menuCanComment = canCreateComment && comments\.canComment;/);
  assert.match(page, /const menuCanFormat = editor !== null && !editor\.isDestroyed && editing;/);
  assert.match(page, /if \(!editor \|\| !canCreateComment \|\| !comments\.canComment \|\| editRefused\) return false;/);
  assert.match(page, /commentLocked: editRefused/);
});

test("unsaved words stay in the editor when the refusal grows into a viewer or commenter role", () => {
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
  const session = new Autosave(
    doc,
    async () => ({ ok: false as const, code: "forbidden", error: "Failed", signInRequired: false }),
    () => {},
    () => {},
  );
  session.change("old and unsaved");
  session.reject("forbidden");
  assert.equal(session.state.status, "readonly");
  assert.equal(session.state.text, "old and unsaved");
  assert.equal(session.state.dirty, true);
  session.dispose();
  const page = read("EditorPage.tsx");
  assert.match(
    page,
    /key=\{`\$\{initial\.artifactId\}:\$\{tabId\}:\$\{pinnedRevision \?\? "live"\}`\}/,
    "the role answer never remounts the editor",
  );
  assert.match(
    page,
    /const readerApplies = readOnly && !permissionLost && collab === null && pinnedRevision === null;/,
    "the downgraded page does not switch to the reader projection",
  );
  assert.match(page, /if \(permissionLost\) return;/, "freshness does not overwrite the screen after the refusal");
  assert.match(page, /if \(permissionLostRef\.current\) return;/, "a late remote read cannot replace the text");
  const reread = page.slice(page.indexOf("permissionRereadOnce("), page.indexOf("const knownRevisionId"));
  assert.match(reread, /queryKeys\.artifact\.detail\(initial\.artifactId\)/, "only the detail query is read again");
  assert.doesNotMatch(reread, /queryKeys\.artifact\.document\(/, "the document query is never refetched");
});

test("the autosave refusal and the refused live session together read the artifact once", () => {
  assert.equal(permissionRefusedOf({ status: "readonly", code: "forbidden" }, null), true);
  assert.equal(permissionRefusedOf({ status: "live" }, { reason: "refused" }), true);
  assert.equal(permissionRefusedOf({ status: "live" }, { reason: "unavailable" }), false);
  assert.equal(permissionRefusedOf({ status: "unsaved" }, null), false);
  const reads: string[] = [];
  const reread = permissionRereadOnce(() => reads.push("detail"));
  const notices = [
    permissionRefusedOf({ status: "live" }, { reason: "refused" }),
    permissionRefusedOf({ status: "readonly", code: "forbidden" }, null),
  ];
  for (const refused of notices) if (refused) reread();
  assert.deepEqual(reads, ["detail"], "two notices produce one detail read");
  const page = read("EditorPage.tsx");
  assert.match(
    page,
    /const requestPermissionReread = useMemo\([\s\S]*?permissionRereadOnce\([\s\S]*?client\.refetchQueries\(\{\s*queryKey: queryKeys\.artifact\.detail\(initial\.artifactId\),\s*exact: true,?\s*\}\)/,
    "the permission read refetches the existing detail query",
  );
  assert.match(
    page,
    /if \(!permissionRefused\) return;\s*requestPermissionReread\(\);/,
    "both refusal notices ask the same once-only read",
  );
  assert.equal(
    (page.match(/refetchQueries\(/g) ?? []).length,
    2,
    "only the detail read and the pinned-version reload refetch",
  );
});

test("a failed permission read leaves the editor role in place and its tools grey", () => {
  const role = artifactRoleOf(detailOf("editor", true));
  assert.equal(role, "editor", "the last good detail keeps the editor role");
  assert.equal(editRefusedOf({ status: "readonly", code: "forbidden" }, role), true);
  assert.equal(editRefusedOf({ status: "conflict", code: "concurrent_edit" }, role), true);
  assert.equal(editRefusedOf({ status: "readonly", code: "forbidden" }, "commenter"), false);
  assert.equal(editRefusedOf({ status: "readonly", code: "forbidden" }, "reader"), false);
  assert.equal(editorRoleOffersEditing("owner"), true);
  assert.equal(editorRoleOffersEditing("editor"), true);
  assert.equal(editorRoleOffersEditing("commenter"), false);
  assert.equal(editorRoleOffersEditing("reader"), false);
  const controls = controlsFor(role);
  const items = documentBarItems({
    controls,
    blockLabel: "Text",
    active: {},
    suggestionsOpen: false,
    suggestionCount: 0,
    hasSelection: true,
    editRefused: true,
  });
  for (const id of [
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
    "comment",
  ]) {
    assert.deepEqual(
      controlOf(items, id),
      { kind: "blocked", reason: ONE_MOMENT_REASON },
      `${id} stays grey while the read has not answered`,
    );
  }
  assert.deepEqual(controlOf(items, "suggestions"), { kind: "enabled" });
  const bar = barMarkup(role, true, true);
  for (const label of ["Undo", "Bold", "Text style", "Add comment"]) {
    assert.equal(hasLabel(bar, label), true);
  }
  assert.equal(bar.includes('aria-disabled="true"'), true, "the failed read keeps the editing tools grey");
  const page = read("EditorPage.tsx");
  assert.match(
    page,
    /const editRefused = editRefusedOf\(state, role\);/,
    "the refusal decision follows the role that the detail brings",
  );
});
