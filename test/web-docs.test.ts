import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const webRoot = path.join(repoRoot, "apps/web");
const contentRoot = path.join(webRoot, "src/content/docs");

function readJson(...segments: string[]): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(repoRoot, ...segments), "utf8")) as Record<string, unknown>;
}

function webFile(...segments: string[]): string {
  const file = path.join(webRoot, ...segments);
  assert.ok(existsSync(file), `missing ${path.relative(repoRoot, file)}`);
  return readFileSync(file, "utf8");
}

function scripts(pkg: Record<string, unknown>): Record<string, string> {
  return (pkg.scripts ?? {}) as Record<string, string>;
}

function dependencies(pkg: Record<string, unknown>, field: string): Record<string, string> {
  return (pkg[field] ?? {}) as Record<string, string>;
}

function configKeys(source: string): string[] {
  return [...source.matchAll(/^ {2}([A-Za-z]+):/gm)].map((match) => match[1] as string);
}

function markdownFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...markdownFiles(full));
    else if (/\.(md|mdx)$/.test(entry.name)) files.push(full);
  }
  return files;
}

function resolvesToPage(url: string): boolean {
  const slug = url.replace(/^\/docs\/?/, "").replace(/\/$/, "");
  const base = path.join(contentRoot, "docs", slug);
  return (
    [".md", ".mdx"].some((ext) => existsSync(base + ext)) ||
    [".md", ".mdx"].some((ext) => existsSync(path.join(base, "index" + ext)))
  );
}

function linkTargets(file: string): string[] {
  const text = readFileSync(file, "utf8").replace(/```[\s\S]*?```/g, "");
  return [...text.matchAll(/!?\[[^\]]*\]\(([^)\s]+)\)/g)].map((match) => match[1] as string);
}

function imageTargets(file: string): string[] {
  const text = readFileSync(file, "utf8").replace(/```[\s\S]*?```/g, "");
  return [...text.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].map((match) => match[1] as string);
}

test("root scripts delegate to the web workspace without replacing the dashboard entry points", () => {
  const scriptsUnderTest = scripts(readJson("package.json"));

  for (const [script, target] of [
    ["web:dev", "dev"],
    ["web:build", "build"],
    ["web:check", "check"],
  ] as const) {
    assert.equal(scriptsUnderTest[script], `bun run --filter '@artiflow/web' ${target}`, script);
  }

  assert.equal(
    scriptsUnderTest["web:verify"],
    "bun run web:check && bun run web:build && bun run --filter '@artiflow/web' verify",
  );

  assert.equal(scriptsUnderTest["dev:web"], "vite --config apps/dashboard/vite.config.ts");
  assert.equal(
    scriptsUnderTest.build,
    "bun run check:docs && bun run check:boundaries && bun run check:comments && bun run check:effects && vite build --config apps/dashboard/vite.config.ts && tsc -p tsconfig.api.json --noEmit",
  );
  assert.equal(scriptsUnderTest.test, "bun test --parallel --timeout 60000 ./test/*.test.ts");
});

test("the web workspace declares the docs toolchain and no server adapter", () => {
  const pkg = readJson("apps/web/package.json");

  assert.equal(pkg.name, "@artiflow/web");
  assert.equal(pkg.private, true);
  const declared = scripts(pkg);
  for (const script of ["dev", "build", "preview", "check"]) {
    assert.equal(typeof declared[script], "string", script);
  }
  assert.equal(declared.verify, "node scripts/check-built.mjs && node scripts/check-reference.mjs");
  const runtime = dependencies(pkg, "dependencies");
  assert.match(runtime.astro ?? "", /^[\^~]?\d/);
  assert.match(runtime["@astrojs/starlight"] ?? "", /^[\^~]?\d/);
  assert.equal(typeof dependencies(pkg, "devDependencies")["@astrojs/check"], "string");
  assert.deepEqual(
    Object.keys(runtime).filter((name) => name.startsWith("@astrojs/") && name !== "@astrojs/starlight"),
    [],
  );
});

test("astro config publishes the site at artiflow.dev with no global base path", () => {
  const source = webFile("astro.config.mjs");

  assert.match(source, /site:\s*["']https:\/\/artiflow\.dev["']/);
  const keys = configKeys(source);
  assert.ok(keys.includes("integrations"), keys.join(","));
  assert.ok(!keys.includes("base"), "the docs mount must not use a global Astro base");
  assert.ok(!keys.includes("adapter"), "static output only");
  assert.match(source, /starlight\(\{/);
});

test("starlight sidebar, css and content collection resolve to files that exist", () => {
  const config = webFile("astro.config.mjs");
  const customCss = config.match(/customCss:\s*\[([^\]]*)\]/);
  assert.ok(customCss?.[1], "customCss lists the Artiflow stylesheet");
  for (const match of (customCss[1] as string).matchAll(/["']([^"']+)["']/g)) {
    const target = path.resolve(webRoot, match[1] as string);
    assert.ok(existsSync(target), `customCss target ${match[1]}`);
  }
  assert.match(config, /^\s+sidebar,$/m, "starlight receives the exported sidebar");

  const collection = webFile("src/content.config.ts");
  assert.match(collection, /docsLoader/);
  assert.match(collection, /docsSchema/);
  assert.match(collection, /docs:\s*defineCollection/);
});

type SidebarEntry = { label?: string; link?: string; autogenerate?: { directory: string }; items?: SidebarEntry[] };

const sidebarLabels = ["Overview", "Quickstart", "Use Artiflow", "Developers", "Self-hosting"];

test("the sidebar follows the reader-first structure and reaches every docs page", async () => {
  const config = (await import(pathToFileURL(path.join(webRoot, "astro.config.mjs")).href)) as {
    sidebar?: SidebarEntry[];
  };
  const sidebar = config.sidebar ?? [];

  assert.deepEqual(
    sidebar.map((entry) => entry.label),
    sidebarLabels,
  );

  const invalid: string[] = [];
  const directories: string[] = [];
  const links: string[] = [];
  const visit = (entry: SidebarEntry, trail: string) => {
    if (entry.items !== undefined) {
      if (entry.autogenerate !== undefined) invalid.push(`${trail}: autogenerate needs a labelled group`);
      if (entry.items.length === 0) invalid.push(`${trail}: empty group`);
      for (const item of entry.items) visit(item, `${trail} > ${item.label ?? "(autogenerated)"}`);
    } else if (entry.autogenerate !== undefined) {
      if (entry.label !== undefined || entry.link !== undefined) {
        invalid.push(`${trail}: autogenerate mixed with label or link`);
      }
      directories.push(entry.autogenerate.directory);
    } else if (entry.link !== undefined) links.push(entry.link);
    else invalid.push(`${trail}: entry needs a link, items or an autogenerate object`);
  };
  for (const entry of sidebar) visit(entry, entry.label ?? "(unlabelled)");
  assert.deepEqual(invalid, []);

  const sections = readdirSync(path.join(contentRoot, "docs"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `docs/${entry.name}`)
    .sort();
  const linkedOnly = sections.filter((section) => !directories.includes(section));
  for (const section of linkedOnly) {
    for (const file of markdownFiles(path.join(contentRoot, section))) {
      const route = `/${path.relative(contentRoot, file).replace(/(\/index)?\.mdx?$/, "")}/`;
      assert.ok(links.includes(route), `${route} is linked from the sidebar or its section is autogenerated`);
    }
  }
  assert.ok(
    directories.every((directory) => sections.includes(directory)),
    "every autogenerated section exists",
  );
  assert.equal(new Set(directories).size, directories.length, "no section is autogenerated twice");

  for (const directory of directories) {
    assert.ok(directory.startsWith("docs/"), `${directory} stays under the /docs route`);
    const dir = path.join(contentRoot, directory);
    assert.ok(existsSync(dir), `${directory} exists in the content collection`);
    assert.ok(markdownFiles(dir).length > 0, `${directory} has authored pages`);
  }

  assert.ok(links.includes("/docs/"), "the docs home is reachable from the sidebar");
  for (const link of links) {
    assert.ok(link.startsWith("/docs/"), `${link} stays under /docs`);
    assert.ok(resolvesToPage(link), `${link} resolves to an authored page`);
  }
});

test("every moved docs URL redirects to a page that exists", async () => {
  const config = (await import(pathToFileURL(path.join(webRoot, "astro.config.mjs")).href)) as {
    redirects?: Record<string, string>;
  };
  const redirects = Object.entries(config.redirects ?? {});
  assert.ok(redirects.length > 0, "moved pages keep their published URLs");
  for (const [source, target] of redirects) {
    assert.ok(source.startsWith("/docs/") && !resolvesToPage(source), `${source} is no longer an authored page`);
    assert.ok(resolvesToPage(target), `${source} redirects to ${target}, an authored page`);
  }
});

test("the docs home is served at /docs and every docs link resolves to a real page", async () => {
  const pages = markdownFiles(contentRoot);
  const home = path.join(contentRoot, "docs/index.md");
  assert.ok(pages.includes(home), "docs content lives under src/content/docs/docs so its route is /docs/");
  const frontmatter = readFileSync(home, "utf8").match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
  assert.match(frontmatter, /^title: \S/m, "docs home needs a title");
  assert.match(frontmatter, /^description: \S/m, "docs home needs a description");

  const config = (await import(pathToFileURL(path.join(webRoot, "astro.config.mjs")).href)) as {
    redirects?: Record<string, string>;
  };
  const redirected = new Set(Object.keys(config.redirects ?? {}).map((source) => `${source.replace(/\/$/, "")}/`));
  const broken: string[] = [];
  for (const file of pages) {
    const images = new Set(imageTargets(file));
    for (const target of linkTargets(file)) {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target)) continue;
      if (images.has(target)) {
        const asset = path.resolve(path.dirname(file), target);
        if (!asset.startsWith(path.join(webRoot, "src/assets") + path.sep) || !existsSync(asset)) {
          broken.push(`${path.relative(repoRoot, file)}: ${target}`);
        }
        continue;
      }
      const url = target.split("#")[0] as string;
      if (!url.startsWith("/docs/") && /\.[a-z]+$/.test(url) && existsSync(path.join(webRoot, "public", url))) continue;
      if (!url.startsWith("/docs/") || !(resolvesToPage(url) || redirected.has(url))) {
        broken.push(`${path.relative(repoRoot, file)}: ${target}`);
      }
    }
  }
  assert.deepEqual(broken, [], "internal docs links are absolute /docs/ routes that resolve to an authored page");
});

test("the site root renders the landing page and links into the docs", () => {
  const page = webFile("src/pages/index.astro");

  assert.doesNotMatch(page, /Astro\.redirect\(/, "the root is a page, not a redirect");
  assert.match(page, /href="\/docs\/"/, "the landing links to the docs home");
  const docsLinks = [...page.matchAll(/["'](\/docs\/[^"'#]*)["']/g)].map((match) => match[1] as string);
  assert.ok(docsLinks.length > 0);
  for (const link of docsLinks) {
    assert.ok(resolvesToPage(link), `${link} resolves to an authored page`);
  }
});
