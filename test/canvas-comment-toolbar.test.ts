import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string): string => readFileSync(new URL(`../apps/dashboard/src/${path}`, import.meta.url), "utf8");

const between = (text: string, start: string, end: string): string => {
  const from = text.indexOf(start);
  assert.notEqual(from, -1, `${start} is present`);
  const to = text.indexOf(end, from);
  assert.notEqual(to, -1, `${end} closes ${start}`);
  return text.slice(from, to + end.length);
};

test("the edit toolbar carries the comment mode beside the add actions", () => {
  const pill = read("canvas/chrome/ToolPill.tsx");
  assert.match(
    pill,
    /import \{ toggleSceneCommenting, useScenePins \} from "\.\.\/scene-comments\.tsx";/,
    "the pill reads the comment mode from the scene provider",
  );
  const button = between(pill, "function CommentButton()", "\n}\n");
  assert.match(button, /label=\{pins\.selecting \? "Done" : "Comment"\}/, "the button reads Comment, then Done");
  assert.match(button, /icon="chat"/, "the chat glyph marks the mode");
  assert.match(button, /pressed=\{pins\.selecting\}/, "the active mode is the pressed one");
  assert.match(button, /onClick=\{\(\) => toggleSceneCommenting\(pins\)\}/, "a press toggles the one shared mode");
  assert.match(button, /if \(pins === null \|\| !pins\.permission\.create\) return null;/, "no permission, no entry");
  const addRectangle = pill.indexOf('label="Add rectangle"');
  const comment = pill.indexOf("<CommentButton />");
  assert.notEqual(addRectangle, -1, "the pill still adds a rectangle");
  assert.notEqual(comment, -1, "the pill renders the comment button");
  assert.equal(addRectangle < comment, true, "Comment sits next to Add text and Add rectangle");
  assert.equal(pill.includes("scene-comment-tools"), false, "the edit bar is the only place the pill needs");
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

test("a reader who may comment gets one floating bar where the edit toolbar sits", () => {
  const scene = read("canvas/scene-comments.tsx");
  const bar = between(scene, "export function SceneCommentReadingBar", "\n}\n");
  assert.match(bar, /if \(pins === null \|\| !pins\.permission\.create\) return null;/, "no permission, no bar");
  assert.match(
    bar,
    /<Toolbar label="Comment" floating className="canvas-pill">/,
    "the bar takes the toolbar position and the chrome",
  );
  assert.equal((bar.match(/<ToolbarButton\b/g) ?? []).length, 1, "Comment is the only action of the reading bar");
  assert.match(bar, /label=\{pins\.selecting \? "Done" : "Comment"\}/, "the bar offers the same two states");
  assert.match(bar, /pressed=\{pins\.selecting\}/);
  assert.match(bar, /onClick=\{\(\) => toggleSceneCommenting\(pins\)\}/);

  const page = read("canvas/canvas-workspace.tsx");
  assert.match(
    page,
    /\{controls\.toolActions \? null : <SceneCommentReadingBar \/>\}/,
    "only the reading side renders the reading bar",
  );
});

test("the canvas chrome keeps no floating comment entry of its own", () => {
  const scene = read("canvas/scene-comments.tsx");
  const chrome = between(scene, "export function SceneCommentChrome", "\n}\n");
  assert.match(
    chrome,
    /\{pins\.kind === "deck" && pins\.permission\.create \? \(/,
    "only the deck, which has no toolbar, keeps the floating toggle",
  );
  assert.equal(
    (chrome.match(/data-scene-comment-toggle/g) ?? []).length,
    1,
    "the canvas chrome no longer draws a second toggle",
  );
});

test("the comment provider wraps the stage and the toolbar together", () => {
  const page = read("canvas/canvas-workspace.tsx");
  const provider = page.indexOf("<SceneComments");
  const stageWrap = page.indexOf('<div className="canvas-stage-wrap" ref={stage}>');
  const pill = page.indexOf("<ToolPill");
  const closed = page.indexOf("</SceneComments>");
  assert.notEqual(provider, -1, "the workspace owns the scene comment provider");
  assert.equal(provider < stageWrap, true, "the provider opens before the stage");
  assert.equal(pill < closed, true, "and closes after the tool pill, so the pill reads its state");
  assert.match(page, /kind="canvas"/, "the workspace keeps the canvas kind");
  const stage = read("canvas/stage/CanvasStage.tsx");
  assert.equal(stage.includes("<SceneComments"), false, "the stage no longer nests a provider of its own");
  assert.match(stage, /<SceneCommentChrome \/>/, "the stage still draws the pins chrome inside the provider");
});
