#!/usr/bin/env node
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HOST_EXTERNAL = ["@opencode/plugin", "@opencode/ui", "@rune/*"];
const SIZE_LIMIT = 2 * 1024 * 1024;
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outfile = resolve(packageRoot, "gui/init.js");

const esbuild = await import("esbuild").catch(() => {
  throw new Error("Artiflow GUI bundle: esbuild is not installed; install workspace dependencies first");
});

const isHostModule = (specifier) =>
  specifier === "@opencode/plugin" || specifier === "@opencode/ui" || specifier.startsWith("@rune/");

const scratch = await mkdtemp(join(tmpdir(), "artiflow-gui-bundle-"));
try {
  const staged = join(scratch, "init.js");
  const result = await esbuild.build({
    absWorkingDir: packageRoot,
    entryPoints: [join(packageRoot, "src/panel/main.ts")],
    outfile: staged,
    bundle: true,
    metafile: true,
    platform: "neutral",
    mainFields: ["module", "main"],
    format: "cjs",
    target: "es2021",
    external: HOST_EXTERNAL,
    legalComments: "none",
    logLevel: "warning",
  });
  const [output] = Object.values(result.metafile.outputs);
  const found = [...new Set(output.imports.filter((entry) => entry.external).map((entry) => entry.path))].sort();
  const unexpected = found.filter((specifier) => !isHostModule(specifier));
  if (unexpected.length > 0)
    throw new Error(`Artiflow GUI bundle: unexpected external modules: ${unexpected.join(", ")}`);
  if (output.bytes >= SIZE_LIMIT)
    throw new Error(`Artiflow GUI bundle: output is ${output.bytes} bytes, at or over the 2 MiB limit`);
  await mkdir(dirname(outfile), { recursive: true });
  await copyFile(staged, outfile);
  console.log(`${outfile}: host ${found.join(", ") || "none"}; ${output.bytes} bytes`);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
