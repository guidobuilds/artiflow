import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { API_V1_RULES } from "../apps/api/src/routes/v1/scopes.ts";
import { buildOpenApiDocument, openApiOperationPath } from "../apps/api/src/routes/v1/openapi.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const committedPath = path.join(root, "apps/web/public/openapi.json");
const docsPath = path.join(root, "apps/web/src/content/docs/docs/developers/http-api.mdx");

type Operation = {
  operationId?: string;
  security?: unknown;
  "x-required-scope"?: string;
  responses?: Record<string, unknown>;
};

const document = buildOpenApiDocument() as {
  openapi?: string;
  paths?: Record<string, Record<string, Operation>>;
};

const paths = document.paths ?? {};

const operations = (): { method: string; path: string; operation: Operation }[] =>
  Object.entries(paths).flatMap(([route, item]) =>
    Object.entries(item).map(([method, operation]) => ({ method: method.toUpperCase(), path: route, operation })),
  );

const collectRefs = (value: unknown, found: string[] = []): string[] => {
  if (Array.isArray(value)) {
    for (const item of value) collectRefs(item, found);
  } else if (value !== null && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      if (key === "$ref" && typeof entry === "string") found.push(entry);
      else collectRefs(entry, found);
    }
  }
  return found;
};

const resolvePointer = (pointer: string): unknown => {
  assert.match(pointer, /^#\//, `every $ref is local, found ${pointer}`);
  return pointer
    .slice(2)
    .split("/")
    .reduce<unknown>((node, key) => {
      const decoded = key.replaceAll("~1", "/").replaceAll("~0", "~");
      return node !== null && typeof node === "object" ? (node as Record<string, unknown>)[decoded] : undefined;
    }, document);
};

test("every scope rule has exactly one operation and every operation maps back to a rule", () => {
  for (const rule of API_V1_RULES) {
    const path = openApiOperationPath(rule.path);
    const operation = paths[path]?.[rule.method.toLowerCase()];
    assert.ok(operation, `missing operation for ${rule.method} ${rule.path}`);
  }
  const mapped = new Set(API_V1_RULES.map((rule) => `${rule.method} ${openApiOperationPath(rule.path)}`));
  const documented = new Set(operations().map(({ method, path }) => `${method} ${path}`));
  assert.deepEqual([...documented].sort(), [...mapped].sort());
  assert.equal(operations().length, API_V1_RULES.length);
  const ids = operations().map(({ operation }) => operation.operationId);
  assert.equal(new Set(ids).size, ids.length, "operationId values are unique");
});

test("the committed openapi.json equals the generated document", () => {
  const expected = `${JSON.stringify(buildOpenApiDocument(), null, 2)}\n`;
  const committed = readFileSync(committedPath, "utf8");
  assert.equal(
    committed,
    expected,
    "apps/web/public/openapi.json is stale; run bun run openapi:generate and commit the result",
  );
});

test("the document is OpenAPI 3.1 shaped, every reference resolves and every operation is scoped", () => {
  assert.match(document.openapi ?? "", /^3\.1/);
  for (const reference of collectRefs(document)) {
    assert.notEqual(resolvePointer(reference), undefined, `unresolved $ref ${reference}`);
  }
  for (const rule of API_V1_RULES) {
    const path = openApiOperationPath(rule.path);
    const operation = paths[path]?.[rule.method.toLowerCase()];
    assert.ok(operation);
    assert.deepEqual(operation.security, [{ bearer: [rule.scope] }], `${rule.method} ${path} security`);
    assert.equal(operation["x-required-scope"], rule.scope, `${rule.method} ${path} x-required-scope`);
    assert.ok(operation.responses && Object.keys(operation.responses).length > 0, "an operation has responses");
  }
});

test("no example or description carries a real-looking token", () => {
  const text = JSON.stringify(buildOpenApiDocument());
  assert.doesNotMatch(text, /eyJ[A-Za-z0-9_-]{8,}\./);
  assert.doesNotMatch(text, /Bearer\s+[A-Za-z0-9._~+/-]{20,}/);
  assert.doesNotMatch(text, /secret[_-]?key["']?\s*[:=]\s*["'][^"']{8,}/i);
});

test("the docs scope table matches the route table exactly", () => {
  const docs = readFileSync(docsPath, "utf8");
  const rows = [...docs.matchAll(/^\|\s*`([A-Z]+)`\s*\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|\s*$/gm)].map((match) => ({
    method: match[1],
    path: match[2],
    scope: match[3],
  }));
  const expected = API_V1_RULES.map((rule) => ({
    method: rule.method,
    path: openApiOperationPath(rule.path),
    scope: rule.scope,
  }));
  const serialize = (rowsToSort: { method?: string; path?: string; scope?: string }[]) =>
    rowsToSort.map((row) => `${row.method} ${row.path} ${row.scope}`).sort();
  assert.deepEqual(serialize(rows), serialize(expected), "the scopes table in http-api.mdx drifted from scopes.ts");
});
