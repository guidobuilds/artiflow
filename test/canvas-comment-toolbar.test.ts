import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { artifactControlsOf } from "@artiflow/domain/artifact-controls";

import { canvasBarItems } from "../apps/dashboard/src/canvas/canvas-tools.ts";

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
  const helper = between(scene, "export const toggleSceneCommenting", "\n};");
  assert.match(helper, /pins\.cancelDraft\(\);/, "toggling drops a pending draft");
  assert.match(helper, /pins\.closeThread\(\);/, "and closes the open thread");
  assert.match(helper, /pins\.setSelecting\(!pins\.selecting\);/);
  assert.equal(
    (scene.match(/pins\.setSelecting\(!pins\.selecting\)/g) ?? []).length,
    1,
    "every surface toggles through the same helper",
  );
  assert.equal(
    (scene.match(/cancelDraft\(\);/g) ?? []).length,
    1,
    "the helper owns the one draft cancel of the toggle",
  );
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
  const scene = read("canvas/scene-comments.tsx");
  assert.equal(scene.includes("SceneCommentReadingBar"), false, "the reading bar is gone");
  assert.equal(workspace.includes("SceneCommentReadingBar"), false, "the workspace renders one bar");
  assert.match(workspace, /<CanvasBar\b/, "the one tools bar serves both containers");
});

test("the shared comment chrome draws no toggle and the deck bar owns the only one", () => {
  const scene = read("canvas/scene-comments.tsx");
  const chrome = between(scene, "export function SceneCommentChrome", "\n}\n");
  assert.equal(chrome.includes("data-scene-comment-toggle"), false, "the chrome draws no toggle for any kind");
  assert.equal(chrome.includes("scene-comment-tools"), false, "the floating deck tools wrapper is gone");
  assert.equal(chrome.includes('pins.kind === "deck"'), false, "no deck special case survives in the chrome");
  assert.match(chrome, /DISMISS_LEVEL\.commentPick/, "the chrome still owns leaving picking");
  const bar = read("deck/deck-bar.tsx");
  assert.match(bar, /data-scene-comment-toggle/, "the deck bar carries the one toggle attribute");
  assert.match(bar, /toggleSceneCommenting\(pins\)/, "and uses the shared toggle helper");
  const css = read("styles/globals.css");
  assert.equal(css.includes(".scene-comment-tools"), false, "the old floating tools rule is deleted");
  assert.equal(css.includes(".scene-comment-toggle"), false, "the old floating toggle rule is deleted");
});

test("no artboard draws a comment entry of its own", () => {
  const layer = read("canvas/interior-comments.tsx");
  assert.equal(layer.includes("canvas-comments-mode"), false, "the interior Comment/Done button is gone");
  assert.equal(layer.includes("canvas-comments-toolbar"), false, "and the bar that held it");
  assert.equal(layer.includes('"Done"'), false, "the canvas offers one Done, in the toolbar");
  assert.equal(layer.includes("setMode"), false, "the interior layer holds no comment mode of its own");
  assert.equal(layer.includes("useDismissLayer"), false, "and no Escape layer of its own either");
  assert.match(
    layer,
    /if \(!canComment\) return null;/,
    "an artboard still draws neither pins nor picking for a reader",
  );
});

test("the scene comment mode picks the element under the cursor inside an artboard", () => {
  const layer = read("canvas/interior-comments.tsx");
  assert.match(
    layer,
    /const pick = \(event: React\.MouseEvent<HTMLDivElement>\) => \{\s*if \(!picking\) return;/,
    "the catcher only picks while the shared mode is on",
  );
  assert.match(
    layer,
    /onPickPoint\(\{\s*x: \(event\.clientX - rect\.left\) \* \(frameW \/ rect\.width\),\s*y: \(event\.clientY - rect\.top\) \* \(frameH \/ rect\.height\),\s*\}\);/,
    "the click becomes the request at the point under the cursor",
  );
  assert.match(layer, /\{picking \? \(/, "the catcher is drawn by the mode, not by local state");
  const stage = read("canvas/stage/CanvasStage.tsx");
  assert.match(
    stage,
    /import \{ FrameScenePins, SceneCommentChrome, useScenePins \} from "\.\.\/scene-comments\.tsx";/,
    "the stage reads the one comment mode",
  );
  assert.match(
    stage,
    /const commentPicking = interiorCommentPickingOf\(\{\s*selecting: scenePins\?\.selecting === true,\s*canComment: comments\.canComment,\s*\}\);/,
    "one rule decides who picks inside the artboard",
  );
  assert.match(
    stage,
    /const requestCommentAt = \(point: Point\) => \{\s*commentSerial\.current \+= 1;\s*setCommentRequest\(\{ serial: commentSerial\.current, point \}\);/,
    "a picked point travels the same request path the shortcut uses",
  );
  assert.match(stage, /picking=\{commentPicking\}/, "the interior layer is driven by the shared mode");
  assert.match(stage, /onDone=\{endCommentPicking\}/, "and it can end that mode when the comment is done");
  assert.match(stage, /onPickPoint=\{requestCommentAt\}/, "and report a picked point as a comment request");
  assert.match(
    stage,
    /interiorPicking=\{entry\.id === artboardFrame\?\.id && commentPicking\}/,
    "only the artboard the interior layer covers hands the click over",
  );
  const card = read("canvas/artboard-frame.tsx");
  assert.match(card, /interiorPicking = false,/, "the artboard takes the handover as an opt-in");
  assert.match(
    card,
    /\{selecting && !interiorPicking && preview\.status === "ready" \? \(/,
    "an artboard the interior layer picks does not draw the scene catcher over it",
  );
});

test("leaving the comment mode drops the interior draft and ends there", () => {
  const layer = read("canvas/interior-comments.tsx");
  assert.match(layer, /const ended = pickingBefore\.current && !picking;/, "ending the mode drops its draft");
  assert.match(
    layer,
    /const failure = await pins\.createThread\(draft, text\);\s*if \(failure === null\) \{\s*setDraft\(null\);\s*onDone\(\);\s*\}/,
    "one created comment ends the mode, as the toolbar always did",
  );
  const scene = read("canvas/scene-comments.tsx");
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
