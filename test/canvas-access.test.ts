import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  canvasControlsOf,
  canvasEdits,
  type CanvasAccess,
  type CanvasControls,
} from "../apps/dashboard/src/canvas/canvas-access.ts";
import { canvasScreenSource } from "./helpers/canvas-source.ts";

const source = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const CANVAS_DIR = fileURLToPath(new URL("../apps/dashboard/src/canvas/", import.meta.url));

const HIDDEN_WHEN_READING = [
  "elementBar",
  "textBar",
  "dragResize",
  "guidesEdit",
  "designSystemEdit",
  "layerReorder",
] as const satisfies readonly (keyof CanvasControls)[];

const editing = Object.fromEntries(HIDDEN_WHEN_READING.map((key) => [key, true]));
const hidden = Object.fromEntries(HIDDEN_WHEN_READING.map((key) => [key, false]));

const EDIT: CanvasControls = { editLocked: false, ...editing } as CanvasControls;
const EDIT_LOCKED: CanvasControls = { editLocked: true, ...editing } as CanvasControls;
const COMMENT: CanvasControls = { editLocked: true, ...hidden } as CanvasControls;
const VIEW: CanvasControls = { editLocked: true, ...hidden } as CanvasControls;

const KEYS = Object.keys(EDIT).sort();

const canvasFiles = (directory: string): string[] =>
  readdirSync(directory)
    .sort()
    .flatMap((entry) => {
      const path = join(directory, entry);
      return statSync(path).isDirectory() ? canvasFiles(path) : [entry];
    });

test("only edit access turns on the editing controls", () => {
  const accesses: CanvasAccess[] = ["edit", "comment", "view"];
  assert.deepEqual(
    accesses.map((access) => canvasEdits(access)),
    [true, false, false],
    "comment behaves like view, so only edit may write",
  );
});

test("the control table for each access keeps every field in one place", () => {
  assert.deepEqual(
    Object.keys(EDIT).sort(),
    ["designSystemEdit", "dragResize", "editLocked", "elementBar", "guidesEdit", "layerReorder", "textBar"],
    "the table names what the canvas shows; a new field must be added to this test too",
  );
});

test("edit access offers every editing control", () => {
  const controls = canvasControlsOf({ access: "edit", readOnly: false });
  assert.deepEqual(Object.keys(controls).sort(), KEYS, "the derived table carries every field");
  assert.deepEqual(controls, EDIT, "a writable edit session shows the whole editor");
});

test("edit access with a read-only session keeps the controls and marks them locked", () => {
  const controls = canvasControlsOf({ access: "edit", readOnly: true });
  assert.deepEqual(controls, EDIT_LOCKED, "a conflict or a forbidden save disables the editor instead of hiding it");
});

test("comment access hides every editing control and stops writing", () => {
  const controls = canvasControlsOf({ access: "comment", readOnly: false });
  assert.deepEqual(controls, COMMENT, "commenting does not bring the editing controls back yet");
  assert.deepEqual(
    canvasControlsOf({ access: "comment", readOnly: true }),
    COMMENT,
    "a read-only session cannot change what a reader mode already hides",
  );
});

test("view access hides every editing control and stops writing", () => {
  const controls = canvasControlsOf({ access: "view", readOnly: false });
  assert.deepEqual(controls, VIEW, "a reader sees the same UI with fewer controls");
  assert.deepEqual(
    canvasControlsOf({ access: "view", readOnly: true }),
    VIEW,
    "a read-only session cannot change what a reader mode already hides",
  );
});

test("the page derives one control table and hands it to the shared editor components", () => {
  const page = canvasScreenSource();
  assert.match(page, /access="edit"/, "the page still opens the canvas for editing until it loads a published version");
  assert.match(page, /access: CanvasAccess;/, "the editor takes the access value as a prop");
  assert.match(
    page,
    /const controls = canvasControlsOf\(\{ access, readOnly \}\);/,
    "one table serves the whole screen",
  );
  assert.match(page, /import \{[^}]*canvasControlsOf[^}]*type CanvasAccess[^}]*\} from "\.\/canvas-access\.ts";/);

  assert.match(
    page,
    /const \{ layerRow, nodeMarkup \} = useNodeRenderers\(\{[\s\S]*?controls,[\s\S]*?\}\);/,
    "the layer rows and node handles know the controls too",
  );
  assert.match(
    page,
    /<CanvasStage[\s\S]*?readOnly=\{controls\.editLocked\}/,
    "the stage and every editing hook read the same lock, so a reader drags nothing",
  );
  assert.doesNotMatch(
    page,
    /readOnly=\{readOnly\}|^\s+readOnly,$/m,
    "no consumer reads the server flag directly and skips the access mode",
  );
});

test("the canvas top bar reads its controls in the shared bar", () => {
  const topbar = source("../apps/dashboard/src/canvas/chrome/TopBar.tsx");
  const editing = source("../apps/dashboard/src/canvas/canvas-editing.tsx");
  const reading = source("../apps/dashboard/src/canvas/canvas-reading.tsx");
  assert.match(topbar, /<ArtifactTopBar\b/, "the canvas renders the shared artifact bar");
  assert.match(topbar, /controls=\{controls\}/, "the shared bar receives the artifact controls");
  assert.match(topbar, /canDelete=\{canDelete\}/, "Delete follows the capability flag");
  assert.match(editing, /canvasTopControlsOf\(\{/, "the editor builds the top bar controls from the role");
  assert.match(editing, /topControls=\{topControls\}/, "the editor hands the artifact controls to the workspace");
  assert.match(reading, /canvasTopControlsOf\(\{/, "the reader builds the top bar controls from the role");
  assert.match(reading, /topControls=\{topControls\}/, "the reader hands the artifact controls to the workspace");
});

test("the stage hands the control table to the element bar and the overlay and the header its states", () => {
  const stage = source("../apps/dashboard/src/canvas/stage/CanvasStage.tsx");
  assert.match(
    stage,
    /textOutline === null \|\| interiorText === null \|\| !controls\.textBar \? null :/,
    "a reader gets no interior text outline",
  );
  assert.match(
    stage,
    /textEditingHere && textOutline !== null && interiorText !== null && controls\.textBar/,
    "a reader gets no text toolbar",
  );
  const textToolbar = source("../apps/dashboard/src/canvas/interior-text-toolbar.tsx");
  assert.match(
    textToolbar,
    /useBarPlacement\(\{ stage, element: shellRef, selection \}\)/,
    "the text toolbar uses the shared placement hook",
  );
  assert.match(textToolbar, /useActionOverflow\(\{/, "the text toolbar uses the shared overflow hook");
  assert.match(textToolbar, /SELECTION_LEAVE_ORDER\.text/, "the text toolbar uses the text leave order");
  const overflowHook = source("../apps/dashboard/src/canvas/hooks/useActionOverflow.ts");
  assert.match(overflowHook, /selectionOverflowOf\(\{/, "the shared overflow hook uses the overflow rule");
  const selectionBar = source("../apps/dashboard/src/canvas/stage/SelectionBar.tsx");
  assert.match(selectionBar, /useBarPlacement\(/);
  assert.match(selectionBar, /useDismissLayer\(focusInside, handlers\.onFocusStage, DISMISS_LEVEL\.selectionBar\)/);
  const workspace = source("../apps/dashboard/src/canvas/canvas-workspace.tsx");
  assert.match(workspace, /useArtboardCommands\(\{/, "the workspace creates one artboard command object");
  assert.match(workspace, /commands=\{commands\}/, "the panel uses it");
  assert.match(
    workspace,
    /artboardCommands=\{propertiesTarget\.kind === "artboard" \? commands : null\}/,
    "the bar shares the panel's commands and only for an artboard",
  );
});

test("every component that gates on the table imports its type", () => {
  const topbar = source("../apps/dashboard/src/canvas/chrome/TopBar.tsx");
  assert.match(topbar, /import type \{ ArtifactControls \} from "@artiflow\/domain\/artifact-controls";/);
  assert.match(topbar, /controls: ArtifactControls;/);
  for (const path of [
    "../apps/dashboard/src/canvas/chrome/PagesPanel.tsx",
    "../apps/dashboard/src/canvas/stage/CanvasStage.tsx",
    "../apps/dashboard/src/canvas/stage/ElementBar.tsx",
    "../apps/dashboard/src/canvas/stage/SelectionOverlay.tsx",
    "../apps/dashboard/src/canvas/stage/useNodeRenderers.tsx",
  ]) {
    const file = source(path);
    assert.match(
      file,
      /import (?:type )?\{[^}]*\bCanvasControls\b[^}]*\} from "\.\.\/canvas-access\.ts";/,
      `${path} imports the type`,
    );
    assert.match(file, /controls: CanvasControls;/, `${path} declares the prop`);
  }
});

test("the reader modes reuse the shared components instead of a second viewer", () => {
  const names = canvasFiles(CANVAS_DIR);
  assert.deepEqual(
    names.filter((name) => /Viewer|ReadOnly|ViewMode|ReadMode/i.test(name)),
    [],
    "access is a value the editor components read, never a second set of components",
  );
  for (const name of [
    "TopBar.tsx",
    "PagesPanel.tsx",
    "LayersPanel.tsx",
    "CanvasStage.tsx",
    "CanvasBar.tsx",
    "ZoomControl.tsx",
  ])
    assert.equal(names.includes(name), true, `${name} is still the one component for every mode`);
});
