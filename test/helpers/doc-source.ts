import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DOC_ROOT = fileURLToPath(new URL("../../apps/dashboard/src/doc/", import.meta.url));
const EDITOR_ENTRY = "doc-editor-page.tsx";
const EDITOR_MODULES = ["doc-selection.ts", "doc-table-selection.ts", "doc-title-link.ts"] as const;

const editorHooks = (): string[] =>
  readdirSync(DOC_ROOT)
    .filter((entry) => /^use-doc-.*\.ts$/.test(entry))
    .sort();

export const docEditorFiles = (): string[] =>
  [EDITOR_ENTRY, ...EDITOR_MODULES, ...editorHooks()].map((entry) => join(DOC_ROOT, entry));

export const docEditorSource = (): string =>
  docEditorFiles()
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");
