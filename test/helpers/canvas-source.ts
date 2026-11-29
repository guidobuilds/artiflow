import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CANVAS_ROOT = fileURLToPath(new URL("../../apps/dashboard/src/canvas/", import.meta.url));
const EDITOR_ENTRY = "CanvasEditorPage.tsx";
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
  ...EDITOR_REGIONS.flatMap((region) => sourcesUnder(join(CANVAS_ROOT, region))),
];

export const canvasEditorSource = (): string =>
  canvasEditorFiles()
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");
