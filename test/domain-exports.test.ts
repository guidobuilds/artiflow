import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const packageDir = new URL("../packages/domain/", import.meta.url);

test("every export of the domain package resolves to an existing file", () => {
  const manifest = JSON.parse(readFileSync(new URL("package.json", packageDir), "utf8"));
  const entries = Object.entries(manifest.exports as Record<string, string>);
  assert.notEqual(entries.length, 0);
  const missing = entries.filter(([, target]) => !existsSync(new URL(target, packageDir)));
  assert.deepEqual(missing, []);
});
