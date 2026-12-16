import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import type { SceneFrame } from "@artiflow/domain/scene";

import { presentFrameOf, presentScaleOf, presentStepOf } from "../apps/dashboard/src/canvas/canvas-present.ts";
import { canvasSearch, parseCanvasSearch, presentMigrationOf } from "../apps/dashboard/src/route-search.ts";
import { DEFAULT_ARTBOARD_VIEWPORT } from "@artiflow/domain/scene-link";
import { canvasEditorSource, canvasTreeSource } from "./helpers/canvas-source.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const PRESENT = source("../apps/dashboard/src/canvas/stage/PresentMode.tsx");
const WORKSPACE = source("../apps/dashboard/src/canvas/canvas-workspace.tsx");
const HEADER = source("../apps/dashboard/src/canvas/stage/ArtboardHeader.tsx");
const READER = source("../apps/dashboard/src/canvas/canvas-reading.tsx");
const ROUTER = source("../apps/dashboard/src/router.tsx");
const LOADERS = source("../apps/dashboard/src/access/artifact-loaders.ts");
const CSS = source("../apps/dashboard/src/styles/globals.css");

const frame = (id: string, page?: string): SceneFrame => ({
  id,
  name: id,
  x: 0,
  y: 0,
  w: 390,
  h: 844,
  nodes: [],
  page,
});

const cssBlock = (selector: string): string => {
  const start = CSS.indexOf(`${selector} {`);
  assert.ok(start >= 0, `the stylesheet declares ${selector}`);
  return CSS.slice(start, CSS.indexOf("}", start));
};

test("the presented artboard is a route search value that drops out when absent", () => {
  assert.deepEqual(parseCanvasSearch({ present: "board-a" }), {
    view: "play",
    frame: "board-a",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.deepEqual(parseCanvasSearch({ present: "  board-a  " }), {
    view: "play",
    frame: "board-a",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.deepEqual(parseCanvasSearch({}), {});
  assert.deepEqual(parseCanvasSearch({ present: undefined }), {});
  for (const bogus of ["", "   ", 3, null, true, ["board-a"]]) {
    assert.deepEqual(parseCanvasSearch({ present: bogus }), {}, JSON.stringify(bogus));
  }
  assert.deepEqual(canvasSearch({ view: "play", frame: "board-a" }), {
    view: "play",
    frame: "board-a",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.deepEqual(canvasSearch({}), {}, "leaving the presentation leaves nothing in the URL");
  assert.deepEqual(parseCanvasSearch(canvasSearch({ view: "play", frame: "board-a" })), {
    view: "play",
    frame: "board-a",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.deepEqual(presentMigrationOf({ present: "board-a" })?.view, "play");
  assert.equal(presentMigrationOf({}), null);
});

test("the canvas route carries the presented artboard in its search", () => {
  assert.match(ROUTER, /parseCanvasSearch,/);
  assert.match(
    ROUTER,
    /const validateCanvasSearch = \(search: CanvasSearchParams & SearchSchemaInput\) => parseCanvasSearch\(search\);/,
  );
  assert.match(ROUTER, /path: "\/canvas\/\$artifactId",\s*validateSearch: validateCanvasSearch,/);
  assert.match(ROUTER, /const search = canvasRoute\.useSearch\(\);/);
  assert.match(
    ROUTER,
    /<CanvasEditorPage artifactId=\{artifactId\} route=\{canvasRouteOf\(search\)\} \/>/,
    "a reload of that URL opens the presentation again",
  );
  assert.match(ROUTER, /loader: prefetchScene,/, "the canvas route normalizes its search where it loads");
  assert.match(LOADERS, /presentMigrationOf\(Object\.fromEntries\(new URLSearchParams\(location\.searchStr\)\)\)/);
  assert.match(LOADERS, /search: canvasSearch\(migrated\),\s*replace: true,/);
  assert.equal(
    ROUTER.includes("const navigate = useNavigate();"),
    false,
    "the canvas route no longer rewrites its own URL from the component",
  );
});

test("Play presents in the editor and never leaves for the old viewer", () => {
  const page = canvasEditorSource();
  assert.equal(page.includes("playHref"), false, "Play stays inside the canvas route");
  assert.match(page, /view: "play"/, "Play is the same view name the old viewer uses");
  assert.match(page, /view: "focus"/, "Focus stays a canvas search value");
  assert.equal(page.includes("focusHref"), false, "Focus is no longer a link out of the app");
  assert.match(
    HEADER,
    /<ToolbarButton label="Play" icon="play" className="size-7 min-w-7" onClick=\{onPresent\} size="sm" \/>/,
  );
  assert.match(page, /onPresent=\{openPresent\}/);
  assert.match(
    WORKSPACE,
    /search: keptSearch\(\{ view: "play", frame: frameId, width: route\.width \}\),/,
    "Play writes the presented artboard into the route search",
  );
  assert.match(WORKSPACE, /import \{ canvasSearch, type CanvasRoute \} from "\.\.\/route-search\.ts";/);
});

test("leaving the presentation returns to the editor route with no present state", () => {
  assert.match(WORKSPACE, /search: keptSearch\(\{ view: "canvas", frame: route\.frame \}\),/);
  assert.match(WORKSPACE, /onExit=\{closePresent\}/);
  assert.match(
    WORKSPACE,
    /if \(playId !== null && !playable\) closePresent\(\);/,
    "a present id this scene cannot show is dropped instead of stranding the URL",
  );
});

test("the presentation is dismissed through the stack, never through a raw Escape handler", () => {
  assert.match(PRESENT, /useDismissLayer\(open, onExit, DISMISS_LEVEL\.dialog\);/);
  assert.match(PRESENT, /import \{ useDismissLayer \} from "@\/components\/ui\/use-dismiss-layer\.ts";/);
  assert.equal(PRESENT.includes('event.key === "Escape"'), false);
  assert.equal(
    canvasTreeSource().includes('event.key === "Escape"'),
    false,
    "the stack stays the only Escape owner anywhere in the canvas",
  );
});

test("the presentation renders the one artboard, interactive, on a dark full-screen backdrop", () => {
  assert.match(PRESENT, /<ArtboardCard/);
  assert.match(PRESENT, /\binteractive\b/);
  assert.match(PRESENT, /textEditing=\{false\}/);
  assert.match(PRESENT, /role="dialog"/);
  assert.match(PRESENT, /aria-modal="true"/);
  assert.match(
    PRESENT,
    /<button ref=\{exit\} type="button" className="canvas-present-button canvas-present-exit" onClick=\{onExit\}>/,
    "the exit control is the presentation's own control",
  );
  assert.match(PRESENT, /Exit presentation/);
  const backdrop = cssBlock(".canvas-present");
  assert.match(backdrop, /position: fixed/);
  assert.match(backdrop, /inset: 0/);
  assert.match(backdrop, /background: #0b0c0e/, "the presentation sits on a dark backdrop");
  assert.match(cssBlock(".canvas-present-actions"), /position: absolute/);
});

test("the presentation keeps the artboard at its size or fits it to the viewport", () => {
  assert.equal(presentScaleOf({ w: 1440, h: 900 }, { w: 390, h: 600 }), 1, "a smaller artboard keeps its size");
  assert.equal(presentScaleOf({ w: 400, h: 400 }, { w: 200, h: 200 }), 1);
  const fitted = presentScaleOf({ w: 1000, h: 800 }, { w: 390, h: 844 });
  assert.ok(fitted < 1 && fitted > 0, "an artboard taller than the viewport shrinks to fit");
  assert.equal(presentScaleOf({ w: 1000, h: 800 }, { w: 2000, h: 1600 }), Math.min(936 / 2000, 736 / 1600));
  assert.equal(presentScaleOf({ w: 0, h: 0 }, { w: 390, h: 844 }), 1, "an unmeasured stage never scales to zero");
  assert.match(PRESENT, /presentScaleOf\(box, \{ w: boxWidth, h: frame\.h \}\)/);
  assert.match(PRESENT, /transform: `translate\(-50%, -50%\) scale\(\$\{scale\}\)`/);
});

test("the presentation holds the keyboard so editor shortcuts stay behind it", () => {
  assert.match(PRESENT, /const swallow = \(event: KeyboardEvent\) => \{\s*event\.stopPropagation\(\);/);
  assert.match(PRESENT, /element\?\.addEventListener\("keydown", swallow, \{ capture: true \}\);/);
  assert.match(PRESENT, /element\?\.removeEventListener\("keydown", swallow, \{ capture: true \}\);/);
  assert.match(PRESENT, /exit\.current\?\.focus\(\);/);
});

test("the arrows walk the artboards of the same page", () => {
  const frames = [frame("a"), frame("b"), frame("c")];
  assert.equal(presentStepOf(frames, "b", 1), "c");
  assert.equal(presentStepOf(frames, "b", -1), "a");
  assert.equal(presentStepOf(frames, "c", 1), null, "the last artboard has no next one");
  assert.equal(presentStepOf(frames, "a", -1), null);
  assert.equal(presentStepOf(frames, "zzz", 1), null);
  assert.equal(presentStepOf(frames, null, 1), null);
  assert.deepEqual(
    presentFrameOf([...frames, frame("d", "page-2")], "d")?.id,
    "d",
    "the presented artboard is found wherever it lives",
  );
  assert.equal(presentFrameOf(frames, null), null);
  assert.equal(presentFrameOf(frames, "zzz"), null);
  assert.match(PRESENT, /window\.addEventListener\("keydown", onKey, \{ capture: true \}\);/);
  assert.match(PRESENT, /const delta = event\.key === "ArrowRight" \? 1 : event\.key === "ArrowLeft" \? -1 : 0;/);
  assert.match(WORKSPACE, /presentStepOf\(presentFrames, playId, delta\)/);
});

test("a reader gets the same presentation as the editor", () => {
  assert.match(READER, /route,/);
  assert.match(READER, /route=\{route\}/);
  assert.match(READER, /export function ReadingCanvas\(/);
  assert.doesNotMatch(READER, /openPresent|navigate\(/, "the reader only forwards the route value it was given");
});
