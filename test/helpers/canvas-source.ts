import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CANVAS_ROOT = fileURLToPath(new URL("../../apps/dashboard/src/canvas/", import.meta.url));
const EDITOR_ENTRY = "CanvasEditorPage.tsx";
const EDITOR_MODULES = ["canvas-editing.tsx", "canvas-workspace.tsx", "canvas-reading.tsx"] as const;
const WORKSPACE_HOOKS = [
  "useAddressCentering.ts",
  "usePlayMode.ts",
  "usePropertiesFocus.ts",
  "useInteractionFocus.ts",
  "useCompareEntry.ts",
  "usePickingEntry.ts",
].map((hook) => `hooks/${hook}`);
const EDITOR_REGIONS = ["chrome", "stage", "inspector", "hooks"] as const;

const sourcesUnder = (directory: string): string[] => {
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .sort()
    .flatMap((entry) => {
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) return sourcesUnder(path);
      return /\.tsx?$/.test(entry) ? [path] : [];
    });
};

export const canvasEditorFiles = (): string[] => [
  join(CANVAS_ROOT, EDITOR_ENTRY),
  ...EDITOR_MODULES.map((module) => join(CANVAS_ROOT, module)),
  ...EDITOR_REGIONS.flatMap((region) => sourcesUnder(join(CANVAS_ROOT, region))),
];

export const canvasScreenFiles = (): string[] => [
  join(CANVAS_ROOT, EDITOR_ENTRY),
  ...[...EDITOR_MODULES, ...WORKSPACE_HOOKS].map((module) => join(CANVAS_ROOT, module)),
];

export const canvasScreenSource = (): string =>
  canvasScreenFiles()
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");

export const canvasEditorSource = (): string =>
  canvasEditorFiles()
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");

export const canvasTreeFiles = (): string[] => sourcesUnder(CANVAS_ROOT);

export const canvasTreeSource = (): string =>
  canvasTreeFiles()
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");

export const canvasCommentFiles = (): string[] => [
  join(CANVAS_ROOT, "interior-comments.tsx"),
  join(CANVAS_ROOT, "interior-comments.ts"),
];

export const canvasCommentSource = (): string =>
  canvasCommentFiles()
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");

export const sceneCommentFiles = (): string[] =>
  [
    "scene-comments.tsx",
    "scene-comments-panel.tsx",
    "scene-comment-dock.tsx",
    "scene-comment-chrome.tsx",
    "scene-frame-pins.tsx",
    "scene-pin-drafts.ts",
    "hooks/useSceneComments.ts",
    "hooks/useSceneCommentPicking.ts",
    "hooks/useSceneThreadActions.ts",
    "hooks/useSceneThreadPlacements.ts",
    "hooks/useSceneDraftPin.ts",
    "hooks/useSceneAutoResolve.ts",
    "hooks/useSceneDockFocusReturn.ts",
  ].map((module) => join(CANVAS_ROOT, module));

export const sceneCommentSource = (): string =>
  sceneCommentFiles()
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");

export const canvasWorkspaceFiles = (): string[] =>
  ["canvas-workspace.tsx", ...WORKSPACE_HOOKS].map((module) => join(CANVAS_ROOT, module));

export const canvasWorkspaceSource = (): string =>
  canvasWorkspaceFiles()
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");
