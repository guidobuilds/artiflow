import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";

import { artboardDigestOf as markupDigestOf } from "../packages/domain/src/scene/artboard-markup.ts";
import { sceneArtboardDigest } from "../packages/domain/src/scene/scene-artboard.ts";
import { sha256HexOfUtf8 } from "../packages/domain/src/sha256.ts";

const ROOT = resolve(new URL("..", import.meta.url).pathname);
const DASHBOARD = join(ROOT, "apps/dashboard/src");
const DOMAIN = join(ROOT, "packages/domain/src");

const sourceFiles = (directory: string): string[] => {
  const files: string[] = [];
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else if (/\.(?:ts|tsx|mts)$/.test(name)) files.push(path);
  }
  return files;
};

const exportsOfDomain = (): ReadonlyMap<string, string> => {
  const manifest = JSON.parse(readFileSync(join(ROOT, "packages/domain/package.json"), "utf8")) as {
    readonly exports: Readonly<Record<string, string>>;
  };
  const entries = new Map<string, string>();
  for (const [name, target] of Object.entries(manifest.exports))
    entries.set(name, resolve(join(ROOT, "packages/domain"), target));
  return entries;
};

const specifiersOf = (source: string): string[] => {
  const specifiers: string[] = [];
  const pattern = /(?:\b(?:import|export)\b[^;]*?\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])([^"']+)\1/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) specifiers.push(match[2] as string);
  return specifiers;
};

const resolveDomainModule = (from: string, specifier: string, entries: ReadonlyMap<string, string>): string | null => {
  if (specifier.startsWith(".")) {
    const base = resolve(from, "..", specifier);
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
      try {
        if (statSync(candidate).isFile()) return candidate;
      } catch {
        continue;
      }
    }
    return null;
  }
  const exact = entries.get(specifier);
  if (exact !== undefined) return exact;
  if (specifier.startsWith("@artiflow/domain/")) {
    const mapped = entries.get(`./${specifier.slice("@artiflow/domain/".length)}`);
    if (mapped !== undefined) return mapped;
  }
  return null;
};

test("every domain module the dashboard imports is free of node: imports", () => {
  const entries = exportsOfDomain();
  const visited = new Set<string>();
  const queue: string[] = [];
  for (const file of sourceFiles(DASHBOARD)) {
    for (const specifier of specifiersOf(readFileSync(file, "utf8"))) {
      if (!specifier.startsWith("@artiflow/domain")) continue;
      const resolved = resolveDomainModule(file, specifier, entries);
      if (resolved !== null) queue.push(resolved);
    }
  }
  const found: string[] = [];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (visited.has(file)) continue;
    visited.add(file);
    const source = readFileSync(file, "utf8");
    for (const specifier of specifiersOf(source)) {
      if (specifier.startsWith("node:")) {
        found.push(`${relative(ROOT, file)} imports ${specifier}`);
        continue;
      }
      const resolved = resolveDomainModule(file, specifier, entries);
      if (resolved !== null && resolve(resolved).startsWith(DOMAIN)) queue.push(resolved);
    }
  }
  assert.ok(visited.size > 0, "the walk reaches domain modules from the dashboard");
  assert.deepEqual(found, []);
});

const nodeSha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

test("the browser and server sha256 digests are byte-identical for every UTF-8 shape", () => {
  for (const text of ["", "hola", "café ñ 漢字", "😀🎉", "\uD800", "\uDC00x", "a\uD800b\uDC01c"]) {
    const expected = nodeSha256(text);
    assert.equal(sha256HexOfUtf8(text), expected, text);
    assert.equal(markupDigestOf(text), expected, text);
    assert.equal(sceneArtboardDigest(text), expected, text);
  }
});
