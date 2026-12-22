import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { artifactControlsOf } from "@artiflow/domain/artifact-controls";

import { canvasBarItems } from "../apps/dashboard/src/canvas/canvas-tools.ts";
import { sceneCommentSource, canvasWorkspaceSource } from "./helpers/canvas-source.ts";
import { dashboardCss } from "./helpers/dashboard-css.ts";

const read = (path: string): string => readFileSync(new URL(`../apps/dashboard/src/${path}`, import.meta.url), "utf8");

const between = (text: string, start: string, end: string): string => {
  const from = text.indexOf(start);
  assert.notEqual(from, -1, `${start} is present`);
  const to = text.indexOf(end, from);
  assert.notEqual(to, -1, `${end} closes ${start}`);
  return text.slice(from, to + end.length);
};

test("the tools bar carries the one Add comment toggle after the edit tools", () => {
  const items = canvasBarItems({
    controls: artifactControlsOf({
      access: "owner",
      artifact: "canvas",
      entry: "app",
      phase: "ready",
      playing: false,
      agentWorking: false,
      step: null,
      fixedWidth: false,
    }),
    tool: "select",
    frame: { id: "frame-1", name: "Board", x: 0, y: 0, w: 400, h: 300, nodes: [] },
    canUndo: true,
    canRedo: true,
    picking: false,
    composing: false,
    lock: null,
    stageReady: true,
  }).flatMap((item) => (item.type === "action" ? [item] : []));
  const ids = items.map((item) => item.id);
  assert.equal(ids.at(-1), "comment", "Add comment is the last action");
  assert.equal(ids.at(-2), "rect", "it sits right after the edit tools");
  const comment = items.at(-1);
  assert.equal(comment?.value.label, "Add comment");
  assert.equal(comment?.value.icon, "chat");
  assert.equal(comment?.value.shortcut, "C");
  assert.equal(comment?.value.pressed, false);
  assert.equal(
    items.find((item) => item.id === "comment" && item.value.pressed)?.value.pressed,
    undefined,
    "no second comment entry exists",
  );
  const bar = read("canvas/chrome/CanvasBar.tsx");
  assert.match(bar, /data-scene-comment-toggle/);
  assert.match(bar, /toggleSceneCommenting\(pins\)/, "the bar toggles the one shared mode");
  assert.equal(bar.includes("CommentButton"), false, "the bar keeps no separate comment button component");
});

test("one helper toggles the mode for the toolbar, the reading bar and the deck", () => {
  const scene = read("canvas/scene-comments.tsx");
  const all = sceneCommentSource();
  const helper = between(scene, "export const toggleSceneCommenting", "\n};");
  assert.match(helper, /pins\.cancelDraft\(\);/, "toggling drops a pending draft");
  assert.match(helper, /pins\.closeThread\(\);/, "and closes the open thread");
  assert.match(helper, /pins\.setSelecting\(!pins\.selecting\);/);
  assert.equal(
    (all.match(/pins\.setSelecting\(!pins\.selecting\)/g) ?? []).length,
    1,
    "every surface toggles through the same helper",
  );
  assert.equal((all.match(/cancelDraft\(\);/g) ?? []).length, 1, "the helper owns the one draft cancel of the toggle");
});

test("a reader who may comment gets the same Add comment action and a viewer none of it", () => {
  const controls = (access: "commenter" | "reader" | "owner") =>
    artifactControlsOf({
      access,
      artifact: "canvas",
      entry: "app",
      phase: "ready",
      playing: false,
      agentWorking: false,
      step: null,
      fixedWidth: false,
    });
  const items = (access: "commenter" | "reader" | "owner") =>
    canvasBarItems({
      controls: controls(access),
      tool: "select",
      frame: { id: "frame-1", name: "Board", x: 0, y: 0, w: 400, h: 300, nodes: [] },
      canUndo: false,
      canRedo: false,
      picking: false,
      composing: false,
      lock: null,
      stageReady: true,
    }).flatMap((item) => (item.type === "action" ? [item] : []));
  const commenter = items("commenter");
  assert.deepEqual(
    commenter.map((item) => item.id),
    ["select", "pan", "comment"],
  );
  assert.equal(commenter.at(-1)?.control.kind, "enabled");
  assert.equal(
    items("reader").some((item) => item.id === "comment"),
    false,
    "no permission, no entry",
  );
  const workspace = read("canvas/canvas-workspace.tsx");
  const scene = sceneCommentSource();
  assert.equal(scene.includes("SceneCommentReadingBar"), false, "the reading bar is gone");
  assert.equal(canvasWorkspaceSource().includes("SceneCommentReadingBar"), false, "the workspace renders one bar");
  assert.match(workspace, /<CanvasBar\b/, "the one tools bar serves both containers");
});

test("the shared comment chrome draws no toggle and the deck bar owns the only one", () => {
  const scene = read("canvas/scene-comment-chrome.tsx");
  const chrome = between(scene, "export function SceneCommentChrome", "\n}\n");
  assert.equal(chrome.includes("data-scene-comment-toggle"), false, "the chrome draws no toggle for any kind");
  assert.equal(chrome.includes("scene-comment-tools"), false, "the floating deck tools wrapper is gone");
  assert.equal(chrome.includes('pins.kind === "deck"'), false, "no deck special case survives in the chrome");
  assert.match(chrome, /DISMISS_LEVEL\.commentPick/, "the chrome still owns leaving picking");
  const bar = read("deck/deck-bar.tsx");
  assert.match(bar, /data-scene-comment-toggle/, "the deck bar carries the one toggle attribute");
  assert.match(bar, /toggleSceneCommenting\(pins\)/, "and uses the shared toggle helper");
  const css = dashboardCss();
  assert.equal(css.includes(".scene-comment-tools"), false, "the old floating tools rule is deleted");
  assert.equal(css.includes(".scene-comment-toggle"), false, "the old floating toggle rule is deleted");
});

test("leaving the comment mode drops the interior draft and ends there", () => {
  const layer = read("canvas/interior-comments.tsx");
  assert.match(layer, /const ended = pickingBefore\.current && !picking;/, "ending the mode drops its draft");
  assert.match(
    layer,
    /const failure = await pins\.createThread\(draft, text\);\s*if \(failure === null\) \{\s*setDraft\(null\);\s*onDone\(\);\s*\}/,
    "one created comment ends the mode, as the toolbar always did",
  );
  const scene = read("canvas/scene-comment-chrome.tsx");
  const chrome = between(scene, "export function SceneCommentChrome", "\n}\n");
  assert.match(
    chrome,
    /useDismissLayer\(\s*pins\?\.selecting === true && pins\.openId === null && pins\.draft === null,\s*\(\) => pins\?\.setSelecting\(false\),\s*DISMISS_LEVEL\.commentPick,\s*\);/,
    "Escape leaves the one comment mode from the chrome that owns it",
  );
  const field = read("components/comments/comment-field.tsx");
  assert.match(
    field,
    /useDismissLayer\(mode === "new" \|\| !empty, cancel, DISMISS_LEVEL\.commentField\);/,
    "the field closes above the mode, so Escape never strands it",
  );
});

test("the comment provider wraps the frame, the stage and the tools bar together", () => {
  const page = read("canvas/canvas-workspace.tsx");
  const provider = page.indexOf("<SceneComments");
  const frame = page.indexOf("<ArtifactFrame");
  const stage = page.indexOf("<CanvasStage");
  const bar = page.indexOf("<CanvasBar");
  const closed = page.indexOf("</SceneComments>");
  assert.notEqual(provider, -1, "the workspace owns the scene comment provider");
  assert.equal(provider < frame, true, "the provider opens before the frame");
  assert.equal(frame < bar && bar < closed, true, "the tools bar sits inside the frame and the provider");
  assert.equal(frame < stage && stage < closed, true, "the stage sits inside the frame and the provider");
  assert.match(page, /kind: "canvas",/, "the workspace keeps the canvas kind");
  const stageFile = read("canvas/stage/CanvasStage.tsx");
  assert.equal(stageFile.includes("<SceneComments"), false, "the stage no longer nests a provider of its own");
  assert.match(stageFile, /<SceneCommentChrome \/>/, "the stage still draws the pins chrome inside the provider");
});
