import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { before } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Host } from "@opencode/plugin/host";

const run = promisify(execFile);
const packageDirectory = fileURLToPath(new URL("../plugins/opencode", import.meta.url));
const guiBundle = fileURLToPath(new URL("../plugins/opencode/dist/gui.cjs", import.meta.url));
const manifest = JSON.parse(readFileSync(join(packageDirectory, "package.json"), "utf8")) as {
  exports: Record<string, string>;
};

before(async () => {
  if (!existsSync(guiBundle)) await run("npm", ["run", "build"], { cwd: packageDirectory });
});

async function install(exports: Record<string, string>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "artiflow-plugin-host-")));
  const directory = join(root, "node_modules", "artiflow-opencode-plugin");
  await mkdir(join(directory, "dist"), { recursive: true });
  await writeFile(join(directory, "package.json"), JSON.stringify({ ...manifest, exports }));
  await copyFile(guiBundle, join(directory, "dist", "gui.cjs"));
  return { root, directory, bundle: join(directory, "dist", "gui.cjs") };
}

test("the real exports map resolves the desktop panel under both names and through the host", async () => {
  const installed = await install(manifest.exports);
  try {
    const gui = Host.resolve({ directory: installed.directory }).gui;
    assert.ok(gui, "the host must resolve a GUI entry for a package that has name and exports");
    assert.equal(fileURLToPath(gui), installed.bundle);
    const hostRequire = createRequire(join(installed.directory, "package.json"));
    for (const name of ["./gui", "./gui-experimental"])
      assert.equal(
        hostRequire.resolve(`artiflow-opencode-plugin/${name.slice(2)}`),
        installed.bundle,
        `export ${name} must resolve to the desktop panel bundle`,
      );
  } finally {
    await rm(installed.root, { recursive: true, force: true });
  }
});

test("dropping the deprecated alias leaves the desktop panel unloaded on this host", async () => {
  const exports = Object.fromEntries(
    Object.entries(manifest.exports).filter(([name]) => name !== "./gui-experimental"),
  );
  const installed = await install(exports);
  try {
    assert.equal(Host.resolve({ directory: installed.directory }).gui, undefined);
  } finally {
    await rm(installed.root, { recursive: true, force: true });
  }
});
