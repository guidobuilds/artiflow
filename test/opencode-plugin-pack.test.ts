import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { appendFile, cp, mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { before } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { skillFilePath } from "../plugins/opencode/src/skill-files.ts";
import { ensurePluginBundles } from "../scripts/ensure-plugin-bundles.ts";

const run = promisify(execFile);
const packageDirectory = fileURLToPath(new URL("../plugins/opencode", import.meta.url));
const skillsDirectory = fileURLToPath(new URL("../skills", import.meta.url));
const workspaceNodeModules = fileURLToPath(new URL("../node_modules", import.meta.url));

interface PackageManifest {
  exports: Record<string, string>;
  files: string[];
  devDependencies: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

const manifest = JSON.parse(readFileSync(join(packageDirectory, "package.json"), "utf8")) as PackageManifest;

const bundleSpecifiers = (target: "dist/server.mjs" | "gui/init.js") => {
  const source = readFileSync(join(packageDirectory, target), "utf8");
  return [
    ...new Set([
      ...[...source.matchAll(/^import\s.*?\bfrom\s*"([^"]+)";$/gm)].map((match) => match[1] as string),
      ...[...source.matchAll(/^export\s.*?\bfrom\s*"([^"]+)";$/gm)].map((match) => match[1] as string),
      ...[...source.matchAll(/\brequire\(\s*"([^"]+)"\s*\)/g)].map((match) => match[1] as string),
      ...[...source.matchAll(/\bimport\(\s*"([^"]+)"\s*\)/g)].map((match) => match[1] as string),
    ]),
  ];
};

const packageOf = (specifier: string) => {
  const [scope, name] = specifier.split("/");
  return specifier.startsWith("@") ? `${scope}/${name}` : (scope as string);
};

const bundleExternals = (target: "dist/server.mjs" | "gui/init.js") =>
  [
    ...new Set(
      bundleSpecifiers(target)
        .filter((specifier) => !isBuiltin(specifier) && !specifier.startsWith(".") && !specifier.startsWith("/"))
        .map(packageOf),
    ),
  ].sort();

const SKILLS = ["creating-artifacts", "designing-artifacts", "using-artiflow", "opencode-large-artifacts"];

before(async () => {
  await ensurePluginBundles();
});

async function packLayout(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "artiflow-pack-"));
  await mkdir(join(root, "plugins"), { recursive: true });
  await cp(packageDirectory, join(root, "plugins/opencode"), {
    recursive: true,
    filter: (source) => !source.includes("node_modules"),
  });
  await cp(skillsDirectory, join(root, "skills"), { recursive: true });
  return root;
}

async function installLayout(root: string): Promise<string> {
  const site = join(root, "site");
  const installed = join(site, "node_modules/artiflow-opencode-plugin");
  await mkdir(installed, { recursive: true });
  await cp(join(root, "plugins/opencode/package.json"), join(installed, "package.json"));
  for (const entry of manifest.files)
    await cp(join(root, "plugins/opencode", entry), join(installed, entry), { recursive: true });
  return installed;
}

test("the tarball manifest ships the plugin-scoped skills", () => {
  assert.ok(manifest.files.includes("skills"), "the packaged files must include the plugin skills");
  assert.equal(existsSync(join(skillsDirectory, "using-artiflow", "SKILL.md")), true);
});

test("a packed install resolves every public export and ships no source", async () => {
  const root = await realpath(await packLayout());
  const installed = join(root, "site/node_modules/artiflow-opencode-plugin");
  try {
    await installLayout(root);
    assert.equal(existsSync(join(installed, "src")), false, "the packed install must not ship the source directory");
    const siteRequire = createRequire(join(root, "site", "index.js"));
    for (const [name, target] of Object.entries(manifest.exports)) {
      assert.ok(existsSync(join(installed, target)), `export ${name} is missing from the packed files`);
      assert.equal(
        siteRequire.resolve(`artiflow-opencode-plugin/${name.slice(2)}`),
        join(installed, target),
        `export ${name} must resolve from an isolated install`,
      );
    }
    assert.throws(
      () => siteRequire.resolve("artiflow-opencode-plugin/server-source"),
      (error: unknown) => {
        assert.match(String(error), /Cannot find module 'artiflow-opencode-plugin\/server-source'/);
        return true;
      },
      "./server-source must not resolve from an isolated install",
    );
    assert.equal(
      siteRequire.resolve("artiflow-opencode-plugin/gui-experimental"),
      join(installed, "gui/plugin.toml"),
      "export ./gui-experimental must resolve to the GUI manifest",
    );
    for (const name of SKILLS) {
      const path = skillFilePath(join(installed, "dist/server.mjs"), name);
      assert.equal(path, join(installed, "skills", name, "SKILL.md"));
      assert.ok(
        readFileSync(path).equals(readFileSync(join(packageDirectory, "skills", name, "SKILL.md"))),
        `${name} was not packed from the plugin package`,
      );
    }
    for (const name of ["creating-artifacts", "using-artiflow"])
      assert.ok(
        !readFileSync(join(installed, "skills", name, "SKILL.md")).equals(
          readFileSync(join(skillsDirectory, name, "SKILL.md")),
        ),
        `${name} shipped the repository MCP skill instead of the plugin adaptation`,
      );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a packed install loads the server entry from outside the monorepo with host peers", async () => {
  const root = await realpath(await packLayout());
  const site = join(root, "site");
  try {
    await installLayout(root);
    await mkdir(join(site, "node_modules", "@opencode"), { recursive: true });
    await symlink(join(workspaceNodeModules, "@opencode/plugin"), join(site, "node_modules", "@opencode/plugin"));
    await symlink(join(workspaceNodeModules, "effect"), join(site, "node_modules", "effect"));
    const { stdout, stderr } = await run(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'const loaded = await import("artiflow-opencode-plugin/server"); console.log(typeof loaded.default);',
      ],
      { cwd: site },
    );
    assert.equal(stdout.trim(), "object");
    assert.equal(stderr.trim(), "");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the package exports the desktop panel through the Psychoscript manifest", () => {
  assert.deepEqual(manifest.exports, {
    "./server": "./dist/server.mjs",
    "./server-standalone": "./dist/server.mjs",
    "./gui-experimental": "./gui/plugin.toml",
  });
  assert.deepEqual(manifest.files, ["skills", "dist", "gui", "README.md"]);
});

test("a packed install resolves ./gui-experimental to gui/plugin.toml and ships gui/init.js", async () => {
  const root = await realpath(await packLayout());
  try {
    const installed = await installLayout(root);
    const siteRequire = createRequire(join(root, "site", "index.js"));
    assert.equal(siteRequire.resolve("artiflow-opencode-plugin/gui-experimental"), join(installed, "gui/plugin.toml"));
    assert.ok(existsSync(join(installed, "gui/init.js")), "the packed install must ship the built GUI entry");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const acceptsGuard = async (root: string) => {
  const { stdout, stderr } = await run(
    process.execPath,
    [join(root, "plugins/opencode/scripts/pack-plugin.mjs"), "verify"],
    { cwd: join(root, "plugins/opencode") },
  );
  assert.equal(stdout.trim(), "");
  assert.equal(stderr.trim(), "");
};

test("the prepack guard refuses an export that points at source", async () => {
  const root = await packLayout();
  try {
    await rewriteManifest(root, (staged) => {
      staged.exports = { ...staged.exports, "./server-source": "./src/index.ts" };
    });
    await refusedByGuard(
      root,
      /export \.\/server-source points at \.\/src\/index\.ts, which is not a built bundle under dist\//,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the prepack guard refuses an export whose built bundle is missing", async () => {
  const root = await packLayout();
  try {
    await rewriteManifest(root, (staged) => {
      staged.exports = { ...staged.exports, "./server-missing": "./dist/missing.mjs" };
    });
    await refusedByGuard(root, /export \.\/server-missing target is missing: \.\/dist\/missing\.mjs/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the prepack guard refuses a manifest that omits dist from the packaged files", async () => {
  const root = await packLayout();
  try {
    await rewriteManifest(root, (staged) => {
      staged.files = staged.files.filter((entry) => entry !== "dist");
    });
    await refusedByGuard(root, /the packaged files omit dist/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the prepack guard refuses a manifest that omits gui from the packaged files", async () => {
  const root = await packLayout();
  try {
    await rewriteManifest(root, (staged) => {
      staged.files = staged.files.filter((entry) => entry !== "gui");
    });
    await refusedByGuard(root, /the packaged files omit gui/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the prepack guard refuses a GUI manifest whose entry is missing", async () => {
  const root = await packLayout();
  try {
    await rewriteGuiManifest(root, (source) => source.replace(/^entry = ".*"$/m, 'entry = "missing.js"'));
    await refusedByGuard(root, /GUI entry is missing: gui\/missing\.js/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the prepack guard refuses a GUI manifest that declares no entry", async () => {
  const root = await packLayout();
  try {
    await rewriteGuiManifest(root, (source) => source.replace(/^entry = ".*"\n/m, ""));
    await refusedByGuard(root, /GUI manifest declares no entry/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the prepack guard refuses a GUI manifest whose version differs from package.json", async () => {
  const root = await packLayout();
  try {
    await rewriteGuiManifest(root, (source) => source.replace(/^version = ".*"$/m, 'version = "0.0.1"'));
    await refusedByGuard(root, /GUI manifest version 0\.0\.1 does not match package\.json version 0\.7\.0/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the prepack guard requires the exact GUI capability list", async () => {
  const root = await packLayout();
  try {
    await rewriteGuiManifest(root, (source) =>
      source.replace(/^capabilities = .*$/m, 'capabilities = ["server-rpc", "embeds", "secrets"]'),
    );
    await refusedByGuard(root, /GUI manifest capabilities must be server-rpc, embeds/);
    await rewriteGuiManifest(root, (source) => source.replace(/^capabilities = .*$/m, 'capabilities = ["server-rpc"]'));
    await refusedByGuard(root, /GUI manifest capabilities must be server-rpc, embeds/);
    await rewriteGuiManifest(root, (source) =>
      source.replace(/^capabilities = .*$/m, 'capabilities = ["server-rpc", "embeds"]'),
    );
    await acceptsGuard(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the prepack guard refuses a GUI bundle that requires an npm package", async () => {
  const root = await packLayout();
  try {
    const target = join(root, "plugins/opencode/gui/init.js");
    await appendFile(target, '\nrequire("left-pad");\n');
    await refusedByGuard(root, /GUI bundle requires modules the host does not provide: left-pad/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the prepack guard accepts the plugin-scoped skills", async () => {
  const root = await packLayout();
  try {
    await acceptsGuard(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the prepack guard refuses a skill that reintroduces the MCP surface", async () => {
  const root = await packLayout();
  try {
    const target = join(root, "plugins/opencode/skills/creating-artifacts/SKILL.md");
    await appendFile(target, "\nCall `artifact_write` for small payloads.\n");
    await assert.rejects(
      run(process.execPath, [join(root, "plugins/opencode/scripts/pack-plugin.mjs"), "verify"], {
        cwd: join(root, "plugins/opencode"),
      }),
      /plugin skill creating-artifacts is not plugin-scoped/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function rewriteManifest(root: string, mutate: (manifest: PackageManifest) => void) {
  const path = join(root, "plugins/opencode/package.json");
  const staged = JSON.parse(readFileSync(path, "utf8")) as PackageManifest;
  mutate(staged);
  await writeFile(path, `${JSON.stringify(staged, null, 2)}\n`);
}

const refusedByGuard = (root: string, pattern: RegExp) =>
  assert.rejects(
    run(process.execPath, [join(root, "plugins/opencode/scripts/pack-plugin.mjs"), "verify"], {
      cwd: join(root, "plugins/opencode"),
    }),
    (error: unknown) => {
      assert.match(String(error), pattern);
      return true;
    },
  );

async function rewriteGuiManifest(root: string, mutate: (source: string) => string) {
  const path = join(root, "plugins/opencode/gui/plugin.toml");
  await writeFile(path, mutate(readFileSync(path, "utf8")));
}

const serverExternal = () => {
  const [external] = bundleExternals("dist/server.mjs");
  assert.ok(external, "the server bundle declares no external package");
  return external;
};

test("the manifest declares every built bundle external as a peer with a version range", () => {
  const peers = manifest.peerDependencies ?? {};
  assert.deepEqual(peers, { "@opencode/plugin": "^2.6.6", effect: "4.1.0" });
  assert.equal(manifest.devDependencies.effect, peers.effect, "effect is pinned to the version OpenCode ships");
  assert.deepEqual(
    bundleExternals("dist/server.mjs").filter((name) => !(name in peers)),
    [],
    "every external the server bundle leaves to the host must be declared as a peer",
  );
  for (const [name, range] of Object.entries(peers)) {
    assert.match(range, /\d/, `peer ${name} must declare a version range, not "${range}"`);
    assert.ok(manifest.devDependencies[name], `peer ${name} must stay in devDependencies`);
  }
  for (const name of bundleExternals("dist/server.mjs"))
    assert.notEqual(
      manifest.peerDependenciesMeta?.[name]?.optional,
      true,
      `the server bundle requires ${name}, so it must not be optional`,
    );
  assert.equal(manifest.peerDependenciesMeta, undefined, "the manifest declares no optional peers");
});

test("the prepack guard refuses a wildcard peer range", async () => {
  const root = await packLayout();
  try {
    const peer = serverExternal();
    await rewriteManifest(root, (staged) => {
      staged.peerDependencies = { ...staged.peerDependencies, [peer]: "*" };
    });
    await refusedByGuard(root, new RegExp(`peer ${peer} must declare a version range`));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the prepack guard refuses a bundle external the manifest does not declare as a peer", async () => {
  const root = await packLayout();
  try {
    const peer = serverExternal();
    await rewriteManifest(root, (staged) => {
      const { [peer]: _dropped, ...rest } = staged.peerDependencies ?? {};
      staged.peerDependencies = rest;
    });
    await refusedByGuard(root, new RegExp(`external ${peer} is not declared in peerDependencies`));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the prepack guard refuses a server external marked optional", async () => {
  const root = await packLayout();
  try {
    const peer = serverExternal();
    await rewriteManifest(root, (staged) => {
      staged.peerDependenciesMeta = { ...staged.peerDependenciesMeta, [peer]: { optional: true } };
    });
    await refusedByGuard(root, new RegExp(`peer ${peer} is optional but the server bundle requires it`));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the prepack guard refuses a peer that development and CI would not install", async () => {
  const root = await packLayout();
  try {
    const peer = serverExternal();
    await rewriteManifest(root, (staged) => {
      const { [peer]: _dropped, ...rest } = staged.devDependencies;
      staged.devDependencies = rest;
    });
    await refusedByGuard(root, new RegExp(`peer ${peer} is missing from devDependencies`));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the prepack guard refuses a peer range that drops the version development uses", async () => {
  const root = await packLayout();
  try {
    const peer = serverExternal();
    await rewriteManifest(root, (staged) => {
      staged.peerDependencies = { ...staged.peerDependencies, [peer]: ">=999.0.0 <1000.0.0" };
    });
    await refusedByGuard(root, new RegExp(`peer ${peer} declares .* which does not cover the development version`));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const TESTED_HOST_VERSIONS = ["2.6.6", "2.6.7", "2.7.0"];

test("the declared host range covers every tested host version", async () => {
  for (const version of TESTED_HOST_VERSIONS) {
    const root = await packLayout();
    try {
      await rewriteManifest(root, (staged) => {
        staged.devDependencies["@opencode/plugin"] = version;
      });
      await acceptsGuard(root);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("the prepack guard interprets every supported range form", async () => {
  const root = await packLayout();
  const supported: [peer: string, range: string][] = [
    ["@opencode/plugin", "^2.6.6"],
    ["@opencode/plugin", ">=2.6.6"],
    ["@opencode/plugin", ">=2.6.6 <3.0.0"],
    ["effect", "~4.1.0"],
    ["effect", "4.1.0"],
    ["effect", "=4.1.0"],
  ];
  try {
    for (const [peer, range] of supported) {
      await rewriteManifest(root, (staged) => {
        staged.peerDependencies = { ...staged.peerDependencies, [peer]: range };
      });
      await acceptsGuard(root);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the prepack guard refuses a peer range it cannot interpret", async () => {
  const root = await packLayout();
  try {
    const peer = serverExternal();
    for (const range of [">2.6.6", "2.x", "<3", "2.6.6 - 2.7.0", ">=44.9.1 <45", ">=2.6.6 || ^5.0.0"]) {
      await rewriteManifest(root, (staged) => {
        staged.peerDependencies = { ...staged.peerDependencies, [peer]: range };
      });
      await refusedByGuard(root, new RegExp(`peer ${peer} declares .* which this check cannot interpret`));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the prepack guard refuses a peer that no runtime bundle leaves external", async () => {
  const root = await packLayout();
  try {
    await rewriteManifest(root, (staged) => {
      staged.peerDependencies = { ...staged.peerDependencies, "left-pad": "^1.0.0" };
      staged.devDependencies = { ...staged.devDependencies, "left-pad": "^1.0.0" };
    });
    await refusedByGuard(root, new RegExp("peer left-pad is not external in any runtime bundle"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the prepack guard reads every specifier form a bundle can leave external", async () => {
  const root = await packLayout();
  const path = join(root, "plugins/opencode/dist/server.mjs");
  const original = readFileSync(path, "utf8");
  const forms: [snippet: string, message: string][] = [
    ['\nexport * from "left-pad";\n', "external left-pad is not declared in peerDependencies"],
    ['\nawait import("right-pad");\n', "external right-pad is not declared in peerDependencies"],
  ];
  try {
    for (const [snippet, message] of forms) {
      await writeFile(path, `${original}${snippet}`);
      await refusedByGuard(root, new RegExp(message));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the prepack guard refuses a peer range that drops a tested host version", async () => {
  const root = await packLayout();
  try {
    await rewriteManifest(root, (staged) => {
      staged.peerDependencies = { ...staged.peerDependencies, "@opencode/plugin": "~2.6.6" };
    });
    await refusedByGuard(
      root,
      new RegExp("peer @opencode/plugin declares .*, which does not cover the tested version 2\\.7\\.0"),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
