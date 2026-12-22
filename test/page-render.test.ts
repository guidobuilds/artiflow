import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

import { artifactControlsOf, type ArtifactControlsInput } from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";

import { effectiveCommentControl } from "../apps/dashboard/src/html/page-comment-control.ts";
import {
  PAGE_EMPTY_EDIT_TEXT,
  PAGE_EMPTY_TITLE,
  PAGE_EMPTY_VIEW_TEXT,
  pageEmptyText,
} from "../apps/dashboard/src/html/page-empty.ts";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const server = await createServer({
  configFile,
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});

type Rendered = ComponentType<Record<string, unknown>>;

let pageBarModule: Record<string, unknown>;
let emptyModule: Record<string, unknown>;
let pillModule: Record<string, unknown>;
let tooltipModule: Record<string, unknown>;
try {
  pageBarModule = await server.ssrLoadModule("/src/html/page-bar.tsx");
  emptyModule = await server.ssrLoadModule("/src/components/chrome/artifact-empty.tsx");
  pillModule = await server.ssrLoadModule("/src/components/chrome/stage-pill.tsx");
  tooltipModule = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
} catch (error) {
  await server.close();
  throw error;
}

after(async () => {
  await server.close();
});

const PageBar = pageBarModule.PageBar as Rendered;
const ArtifactEmpty = emptyModule.ArtifactEmpty as Rendered;
const StagePill = pillModule.StagePill as Rendered;
const TooltipProvider = tooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;

const withProvider = (node: ReactNode) => renderToStaticMarkup(createElement(TooltipProvider, null, node));

const phases: readonly ArtifactControlsInput["phase"][] = ["ready", "old-version", "empty", "loading"];

const controlsFor = (access: ArtifactAccess, phase: ArtifactControlsInput["phase"], pageCanComment = true) => {
  const roleControls = artifactControlsOf({
    access,
    artifact: "html",
    entry: "app",
    phase,
    playing: false,
    agentWorking: false,
    step: null,
    fixedWidth: false,
  });
  return {
    ...roleControls,
    comment: effectiveCommentControl(roleControls.comment, pageCanComment, phase),
  };
};

const barMarkup = (
  access: ArtifactAccess,
  phase: ArtifactControlsInput["phase"],
  patch: Record<string, unknown> = {},
) =>
  withProvider(
    createElement(PageBar, {
      controls: controlsFor(access, phase, (patch.pageCanComment as boolean | undefined) ?? true),
      commenting: false,
      onReload: () => {},
      onComment: () => {},
      ...patch,
    }),
  );

const hasLabel = (html: string, label: string) => html.includes(`aria-label="${label}"`);
const tagOf = (html: string, label: string): string => {
  const at = html.indexOf(`aria-label="${label}"`);
  if (at === -1) return "";
  const start = html.lastIndexOf("<", at);
  const end = html.indexOf(">", at);
  return html.slice(start, end + 1);
};

test("the rendered bottom bar shows both tools for roles that can comment and only Reload page for a viewer", () => {
  for (const access of ["owner", "editor", "commenter"] as const) {
    for (const phase of phases) {
      const html = barMarkup(access, phase);
      assert.match(html, /role="toolbar"/);
      assert.match(html, /aria-label="Page tools"/);
      assert.equal(hasLabel(html, "Reload page"), true, `${access}/${phase} renders Reload page`);
      assert.equal(hasLabel(html, "Add comment"), true, `${access}/${phase} renders Add comment`);
      assert.ok(
        html.indexOf('aria-label="Reload page"') < html.indexOf('aria-label="Add comment"'),
        "Reload page comes before Add comment",
      );
      const reload = tagOf(html, "Reload page");
      const comment = tagOf(html, "Add comment");
      const reloadGrey = phase === "empty" || phase === "loading";
      const commentGrey = phase !== "ready";
      assert.equal(reload.includes('aria-disabled="true"'), reloadGrey, `${access}/${phase} reload state`);
      assert.equal(comment.includes('aria-disabled="true"'), commentGrey, `${access}/${phase} comment state`);
    }
  }
  for (const phase of phases) {
    const html = barMarkup("reader", phase);
    assert.equal(hasLabel(html, "Reload page"), true, `viewer/${phase} keeps Reload page`);
    assert.equal(hasLabel(html, "Add comment"), false, `viewer/${phase} has no Add comment`);
    assert.equal((html.match(/<button/g) ?? []).length, 1, `viewer/${phase} has one button`);
    assert.equal(hasLabel(html, "Reload page") && tagOf(html, "Reload page").includes("aria-disabled"), true);
    const reloadGrey = phase === "empty" || phase === "loading";
    assert.equal(tagOf(html, "Reload page").includes('aria-disabled="true"'), reloadGrey);
  }
});

test("Add comment reports pressed while choosing or composing", () => {
  const choosing = barMarkup("owner", "ready", { commenting: true });
  assert.match(tagOf(choosing, "Add comment"), /aria-pressed="true"/);
  const idle = barMarkup("owner", "ready", { commenting: false });
  assert.match(tagOf(idle, "Add comment"), /aria-pressed="false"/);
});

test("a ready page whose server permission denies commenting drops Add comment from the bar", () => {
  const denied = barMarkup("owner", "ready", { pageCanComment: false });
  assert.equal(hasLabel(denied, "Add comment"), false);
  assert.equal(hasLabel(denied, "Reload page"), true);
  for (const phase of ["old-version", "empty", "loading"] as const) {
    const roleTable = barMarkup("owner", phase, { pageCanComment: false });
    assert.equal(hasLabel(roleTable, "Add comment"), true, `${phase} keeps the role table control`);
  }
});

test("the empty block renders the two copies the role can see", () => {
  assert.equal(pageEmptyText(true), PAGE_EMPTY_EDIT_TEXT);
  assert.equal(pageEmptyText(false), PAGE_EMPTY_VIEW_TEXT);
  const editor = withProvider(createElement(ArtifactEmpty, { title: PAGE_EMPTY_TITLE, text: pageEmptyText(true) }));
  assert.match(editor, />Nothing here yet</);
  assert.match(editor, /Or ask your agent to make it\./);
  assert.equal(editor.includes(PAGE_EMPTY_VIEW_TEXT), false);
  const viewer = withProvider(createElement(ArtifactEmpty, { title: PAGE_EMPTY_TITLE, text: pageEmptyText(false) }));
  assert.match(viewer, />Nothing here yet</);
  assert.match(viewer, /It shows up here as soon as someone adds it\./);
  assert.equal(viewer.includes(PAGE_EMPTY_EDIT_TEXT), false);
});

test("the stage pill is a status that can say the choosing-place message", () => {
  const choosing = renderToStaticMarkup(createElement(StagePill, { label: "Click where you want to comment" }));
  assert.match(choosing, /role="status"/);
  assert.match(choosing, /Click where you want to comment/);
  const working = renderToStaticMarkup(createElement(StagePill, {}));
  assert.match(working, /Agent is working/);
});
