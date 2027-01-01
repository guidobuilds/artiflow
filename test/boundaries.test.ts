import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const checker = path.join(repoRoot, "scripts/check-boundaries.mjs");

function runChecker(root: string) {
  return spawnSync(process.execPath, [checker, "--root", root], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 20_000,
  });
}

const FIXTURE_SOURCES: Record<string, string> = {
  "apps/dashboard/src/leaks-api.ts": 'import { createApp } from "../../api/src/app.ts";\n',
  "apps/dashboard/src/leaks-db.ts": 'import { readFile } from "node:fs/promises";\n',
  "apps/dashboard/src/leaks-sdk.ts": 'import { S3Client } from "@aws-sdk/client-s3";\n',
  "apps/dashboard/src/leaks-type.ts": 'import type { Pool } from "pg";\n',
  "packages/domain/src/leaks-hono.ts": 'import { Hono } from "hono";\n',
  "apps/api/src/leaks-dashboard.ts": 'import { cn } from "../../dashboard/src/lib/utils.ts";\n',
  "apps/api/src/leaks-web.ts": 'import { render } from "src/web/render.ts";\n',
  "plugins/opencode/src/leaks-api.ts": 'import { app } from "../../../apps/api/src/app.ts";\n',
  "packages/contracts/src/leaks-domain.ts": 'import { anchors } from "@artiflow/domain/comment-anchors";\n',
  "packages/contracts/src/leaks-sdk.ts": 'import { createSdkClient } from "@artiflow/sdk/client";\n',
  "packages/domain/src/leaks-io.ts": 'import { readFile } from "node:fs";\n',
  "packages/mcp-server/src/leaks-pg.ts": 'import { Pool } from "pg";\n',
  "packages/mcp-server/src/leaks-hono.ts": 'import { Hono } from "hono";\n',
  "packages/mcp-apps/src/leaks-pg.ts": 'import { Pool } from "pg";\n',
  "packages/mcp-apps/src/leaks-io.ts": 'import { readFile } from "node:fs";\n',
  "packages/contracts/src/leaks-domain-rel.ts": 'import { work } from "../../domain/src/work.ts";\n',
  "packages/domain/src/leaks-commented.ts":
    'import {\n  // the whole app\n  app, /* it */\n} from "../../../apps/api/src/app.ts";\n',
  "packages/domain/src/leaks-require.ts": 'const app = require("../../../apps/api/src/app.ts");\n',
  "packages/domain/src/leaks-template.ts": "const app = import(`../../../apps/api/src/app.ts`);\n",
};

const EXPECTED_VIOLATIONS = [
  ["packages/domain/src/leaks-commented.ts:1", "../../../apps/api/src/app.ts"],
  ["packages/domain/src/leaks-require.ts:1", "../../../apps/api/src/app.ts"],
  ["packages/domain/src/leaks-template.ts:1", "../../../apps/api/src/app.ts"],
  ["apps/dashboard/src/leaks-api.ts:1", "../../api/src/app.ts"],
  ["apps/dashboard/src/leaks-db.ts:1", "node:fs/promises"],
  ["apps/dashboard/src/leaks-sdk.ts:1", "@aws-sdk/client-s3"],
  ["apps/dashboard/src/leaks-type.ts:1", "pg"],
  ["packages/domain/src/leaks-hono.ts:1", "hono"],
  ["apps/api/src/leaks-dashboard.ts:1", "../../dashboard/src/lib/utils.ts"],
  ["apps/api/src/leaks-web.ts:1", "src/web/render.ts"],
  ["plugins/opencode/src/leaks-api.ts:1", "../../../apps/api/src/app.ts"],
  ["packages/contracts/src/leaks-domain.ts:1", "@artiflow/domain"],
  ["packages/contracts/src/leaks-sdk.ts:1", "@artiflow/sdk"],
  ["packages/domain/src/leaks-io.ts:1", "node:fs"],
  ["packages/mcp-server/src/leaks-pg.ts:1", "pg"],
  ["packages/mcp-server/src/leaks-hono.ts:1", "hono"],
  ["packages/mcp-apps/src/leaks-pg.ts:1", "pg"],
  ["packages/mcp-apps/src/leaks-io.ts:1", "node:fs"],
  ["packages/contracts/src/leaks-domain-rel.ts:1", "../../domain/src/work.ts"],
] as const;

test("check-boundaries reports every forbidden workspace edge and exits 1", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "artiflow-boundaries-"));
  try {
    for (const [file, content] of Object.entries(FIXTURE_SOURCES)) {
      const target = path.join(fixture, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content);
    }

    const result = runChecker(fixture);
    const output = `${result.stdout}${result.stderr}`;
    assert.equal(result.status, 1, output);
    for (const [location, specifier] of EXPECTED_VIOLATIONS) {
      assert.ok(output.includes(location), `missing ${location} in:\n${output}`);
      assert.ok(output.includes(specifier), `missing ${specifier} in:\n${output}`);
    }
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("check-boundaries accepts allowed edges and exits 0", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "artiflow-boundaries-"));
  try {
    const allowed: Record<string, string> = {
      "apps/dashboard/src/ok.ts": [
        'import { render } from "@/lib/utils.ts";',
        'import { anchor } from "@artiflow/domain/comment-anchors";',
        'import { clsx } from "clsx";',
        'import type { ReactNode } from "react";',
        'import { only } from "./only.ts";',
        "",
      ].join("\n"),
      "apps/dashboard/src/only.ts": "export const only = 1;\n",
      "packages/domain/src/ok.ts": 'import { work } from "./work.ts";\n',
      "packages/domain/src/work.ts": "export const work = 1;\n",
      "apps/api/src/ok.ts": [
        'import { anchor } from "@artiflow/domain/comment-anchors";',
        'import { Hono } from "hono";',
        'import pg from "pg";',
        "",
      ].join("\n"),
      "plugins/opencode/src/ok.ts": 'import { work } from "../../../packages/domain/src/work.ts";\n',
      "apps/dashboard/src/ok-contracts.ts":
        'import { artifactListResponseSchema } from "@artiflow/contracts/artifacts";\n',
      "apps/dashboard/src/ok-sdk.ts": 'import { createSdkClient } from "@artiflow/sdk/client";\n',
    };
    for (const [file, content] of Object.entries(allowed)) {
      const target = path.join(fixture, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content);
    }

    const result = runChecker(fixture);
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

async function checkFixture(files: Record<string, string>) {
  const fixture = await mkdtemp(path.join(tmpdir(), "artiflow-boundaries-"));
  try {
    for (const [file, content] of Object.entries(files)) {
      const target = path.join(fixture, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content);
    }
    const result = runChecker(fixture);
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
}

const API_APP = { "apps/api/src/app.ts": "export const app = 1;\n" };

const APP_IMPORTS_FROM_PACKAGES: Record<string, string> = {
  relative: 'import { app } from "../../../apps/api/src/app.ts";\n',
  alias: 'import { app } from "@artiflow/api/app";\n',
  reexport: 'export { app } from "../../../apps/api/src/app.ts";\n',
  "reexport-all": 'export * from "../../../apps/api/src/app.ts";\n',
  type: 'import type { App } from "../../../apps/api/src/app.ts";\n',
  dynamic: 'export const load = () => import("../../../apps/api/src/app.ts");\n',
};

for (const owner of ["domain", "mcp-server", "mcp-apps", "plugin-core", "future"]) {
  test(`check-boundaries keeps application code out of packages/${owner} in every import form`, async () => {
    const files: Record<string, string> = { ...API_APP };
    for (const [form, source] of Object.entries(APP_IMPORTS_FROM_PACKAGES))
      files[`packages/${owner}/src/${form}.ts`] = source;
    const { status, output } = await checkFixture(files);
    assert.equal(status, 1, output);
    for (const form of Object.keys(APP_IMPORTS_FROM_PACKAGES))
      assert.match(output, new RegExp(`packages/${owner}/src/${form}\\.ts:1: .*packages must not import app code`));
  });
}

test("check-boundaries accepts packages that import each other in every form", async () => {
  const { status, output } = await checkFixture({
    "packages/domain/src/kinds.ts": "export const kinds = 1;\n",
    "packages/mcp-server/src/ok.ts": [
      'import { kinds } from "@artiflow/domain/kinds";',
      'import type { Kinds } from "../../domain/src/kinds.ts";',
      'export * from "@artiflow/domain/kinds";',
      'export const load = () => import("@artiflow/domain/kinds");',
      "",
    ].join("\n"),
  });
  assert.equal(status, 0, output);
});

test("check-boundaries reads imports around block comments, however many stars and slashes they hold", async () => {
  const app = '"../../../apps/api/src/app.ts"';
  const { status, output } = await checkFixture({
    ...API_APP,
    "packages/domain/src/unclosed.ts": "import /*" + "*//*".repeat(2_000) + "\nimport { app } from " + app + ";\n",
    "packages/domain/src/starred.ts": "import { /*** a * b / c ***/ app /**/ } from " + app + ";\n",
    "packages/domain/src/multiline.ts": "import {\n  /*\n   * the app\n   */\n  app,\n} from " + app + ";\n",
    "packages/domain/src/quoted.ts": 'import { /* it\'s "the" app */ app } from ' + app + ";\n",
  });
  assert.equal(status, 1, output);
  for (const place of ["unclosed.ts:2", "starred.ts:1", "multiline.ts:1", "quoted.ts:1"])
    assert.ok(output.includes(`packages/domain/src/${place}: `), `missing ${place} in:\n${output}`);
  assert.match(output, /4 forbidden import\(s\)/);
});

const ROUTE = { "apps/api/src/routes/assets.ts": "export const asset = 1;\n" };
const exceptionFor = (file: string) =>
  JSON.stringify({ "routes-as-library": [{ file, imports: "apps/api/src/routes/assets.ts" }] });

test("check-boundaries rejects routes imported as a library", async () => {
  const { status, output } = await checkFixture({
    ...ROUTE,
    "apps/api/src/collab/static.ts": 'import { asset } from "../routes/assets.ts";\n',
    "apps/api/src/collab/type.ts": 'import type { Asset } from "../routes/assets.ts";\n',
    "apps/api/src/collab/reexport.ts": 'export { asset } from "../routes/assets.ts";\n',
    "apps/api/src/collab/dynamic.ts": 'export const load = () => import("../routes/assets.ts");\n',
    "scripts/reads-route.mjs": 'import { asset } from "../apps/api/src/routes/assets.ts";\n',
  });
  assert.equal(status, 1, output);
  for (const file of ["apps/api/src/collab/static", "apps/api/src/collab/type", "apps/api/src/collab/reexport"])
    assert.match(output, new RegExp(`${file}\\.ts:1: .*routes is not a library`));
  assert.match(output, /apps\/api\/src\/collab\/dynamic\.ts:1: .*routes is not a library/);
  assert.match(output, /scripts\/reads-route\.mjs:1: .*routes is not a library/);
});

test("check-boundaries lets app.ts, other routes, tests and a listed exception import a route", async () => {
  const { status, output } = await checkFixture({
    ...ROUTE,
    "apps/api/src/app.ts": 'import { asset } from "./routes/assets.ts";\n',
    "apps/api/src/routes/v1/bytes.ts": 'import { asset } from "../assets.ts";\n',
    "test/assets.test.ts": 'import { asset } from "../apps/api/src/routes/assets.ts";\n',
    "apps/api/src/collab/socket.ts": 'import { asset } from "../routes/assets.ts";\n',
    "scripts/boundary-exceptions.json": exceptionFor("apps/api/src/collab/socket.ts"),
  });
  assert.equal(status, 0, output);
});

test("check-boundaries fails on an exception nothing needs any more", async () => {
  const { status, output } = await checkFixture({
    ...ROUTE,
    "apps/api/src/collab/socket.ts": "export const socket = 1;\n",
    "scripts/boundary-exceptions.json": exceptionFor("apps/api/src/collab/socket.ts"),
  });
  assert.equal(status, 1, output);
  assert.match(
    output,
    /boundary-exceptions\.json: routes-as-library no longer needs apps\/api\/src\/collab\/socket\.ts/,
  );
});

test("check-boundaries rejects an import its own package does not declare", async () => {
  const { status, output } = await checkFixture({
    "package.json": JSON.stringify({ name: "root", devDependencies: { hono: "1", lib0: "1", pg: "1" } }),
    "apps/api/package.json": JSON.stringify({
      name: "@artiflow/api",
      dependencies: { hono: "1" },
      devDependencies: { jose: "1" },
    }),
    "apps/api/src/ok.ts":
      'import { Hono } from "hono/tiny";\nimport { join } from "path";\nimport fs from "node:fs";\n',
    "apps/api/src/missing.ts": 'import type { Pool } from "pg";\n',
    "apps/api/src/dev-only.ts": 'import { SignJWT } from "jose";\n',
    "apps/dashboard/package.json": JSON.stringify({ name: "@artiflow/dashboard", dependencies: { yjs: "1" } }),
    "apps/dashboard/src/ok.ts": 'import * as Y from "yjs";\nimport { a } from "@/a.ts";\nimport { b } from "./b.ts";\n',
    "apps/dashboard/src/hoisted.ts": 'import { encoding } from "lib0/encoding";\n',
    "packages/domain/package.json": JSON.stringify({ name: "@artiflow/domain" }),
    "apps/web/package.json": "{}",
    "apps/web/src/hoisted.ts": 'import { z } from "zod";\n',
    "packages/domain/src/hoisted.ts": 'export const load = () => import("@artiflow/contracts/errors");\n',
  });
  assert.equal(status, 1, output);
  for (const line of [
    'apps/api/src/missing.ts:1: import "pg" — pg is not declared in apps/api/package.json',
    'apps/api/src/dev-only.ts:1: import "jose" — jose is a devDependency in apps/api/package.json, and the production image does not install those',
    'apps/dashboard/src/hoisted.ts:1: import "lib0/encoding" — lib0 is not declared in apps/dashboard/package.json',
    'apps/web/src/hoisted.ts:1: import "zod" — zod is not declared in apps/web/package.json',
    'packages/domain/src/hoisted.ts:1: import "@artiflow/contracts/errors" — @artiflow/contracts is not declared in packages/domain/package.json',
  ])
    assert.ok(output.includes(line), `missing ${line} in:\n${output}`);
  assert.match(output, /5 forbidden import\(s\)/);
});

test("check-boundaries lets only the OpenCode panel import the ui module its host provides", async () => {
  const { status, output } = await checkFixture({
    "package.json": JSON.stringify({ name: "root" }),
    "plugins/opencode/package.json": JSON.stringify({ name: "artiflow-opencode-plugin" }),
    "plugins/opencode/src/panel/main.ts": 'import ui from "@opencode/ui";\n',
    "plugins/opencode/src/index.ts": 'import ui from "@opencode/ui";\n',
  });
  assert.equal(status, 1, output);
  assert.match(output, /plugins\/opencode\/src\/index\.ts:1: import "@opencode\/ui"/);
  assert.match(output, /1 forbidden import\(s\)/);
});

test("check-boundaries rejects SQL in a route and allows the schema constants", async () => {
  const { status, output } = await checkFixture({
    "apps/api/src/adapters/postgres/db/artifact-schema.ts":
      "export const artifacts = 1;\nexport const MAX_BYTES = 2;\n",
    "apps/api/src/routes/operators.ts": 'import { eq } from "drizzle-orm";\n',
    "apps/api/src/routes/driver.ts": 'import type { Pool } from "pg";\n',
    "apps/api/src/routes/v1/table.ts":
      'import { MAX_BYTES, artifacts } from "../../adapters/postgres/db/artifact-schema.ts";\n',
    "apps/api/src/adapters/postgres/db/tables.ts": 'export { artifacts } from "./artifact-schema.ts";\n',
    "apps/api/src/adapters/postgres/db/client.ts": "export type Database = object;\nexport const connect = 1;\n",
    "apps/api/src/routes/reexported-table.ts": 'import { artifacts } from "../adapters/postgres/db/tables.ts";\n',
    "apps/api/src/routes/connection.ts": 'import { connect } from "../adapters/postgres/db/client.ts";\n',
    "apps/api/src/routes/constant.ts": 'import { MAX_BYTES } from "../adapters/postgres/db/artifact-schema.ts";\n',
    "apps/api/src/routes/constants.ts":
      'import {\n  MAX_BYTES,\n  MAX_BYTES as LIMIT,\n} from "../adapters/postgres/db/artifact-schema.ts";\n',
    "apps/api/src/routes/database.ts": 'import type { Database } from "../adapters/postgres/db/client.ts";\n',
    "apps/api/src/routes/many-constants.ts":
      'import { MAX_ARTIFACT_BYTES, MAX_CHUNK_BYTES, MAX_ASSET_BYTES, MAX_BYTES, artifacts } from "../adapters/postgres/db/artifact-schema.ts";\n',
    "apps/api/src/routes/builder.ts": "export const read = (database) => database.db.select();\n",
    "apps/api/src/routes/relational.ts": "export const read = ({ db }) => db.query.artifacts.findMany();\n",
    "apps/api/src/routes/raw.ts": 'export const read = (database) => database.pool.query("select 1");\n',
    "apps/api/src/routes/composes.ts":
      "export const run = (db, change) => db.transaction((tx) => change(tx));\nexport const id = (c) => c.req.query('id');\n",
    "apps/api/src/application/query.ts":
      'import { eq } from "drizzle-orm";\nexport const read = (db) => db.select();\n',
  });
  assert.equal(status, 1, output);
  for (const file of [
    "operators",
    "driver",
    "v1/table",
    "reexported-table",
    "connection",
    "many-constants",
    "builder",
    "relational",
    "raw",
  ])
    assert.match(output, new RegExp(`routes/${file}\\.ts:1: .*routes hold no SQL`));
  assert.match(output, /9 forbidden import\(s\)/);
});

test("check-boundaries keeps MCP out of the API modules that HTTP shares", async () => {
  const { status, output } = await checkFixture({
    "packages/mcp-server/src/doc-tools.ts": "export type Handler = object;\n",
    "apps/api/src/mcp/backend.ts":
      'import type { Handler } from "@artiflow/mcp-server/doc-tools";\nexport type B = Handler;\n',
    "apps/api/src/app.ts":
      'import type { Handler } from "@artiflow/mcp-server/doc-tools";\nimport "./mcp/backend.ts";\n',
    "apps/api/src/routes/v1/doc.ts": 'import type { Handler } from "@artiflow/mcp-server/doc-tools";\n',
    "apps/api/src/application/doc.ts": 'export type { Handler } from "@artiflow/mcp-server/doc-tools";\n',
    "apps/api/src/http/principal.ts": 'import type { B } from "../mcp/backend.ts";\n',
  });
  assert.equal(status, 1, output);
  for (const file of ["routes/v1/doc", "application/doc", "http/principal"])
    assert.match(output, new RegExp(`${file}\\.ts:1: .*only apps/api/src/app\\.ts and apps/api/src/mcp may import`));
  assert.match(output, /3 forbidden import\(s\)/);
});

const INITIAL_EXCEPTIONS: Record<string, readonly string[]> = {
  "routes-as-library": ["scripts/generate-openapi.ts -> apps/api/src/routes/v1/openapi.ts"],
  "mcp-outside-mcp": [
    "apps/api/src/application/documents/doc-history.ts -> packages/mcp-server",
    "apps/api/src/application/documents/doc-suggestions.ts -> packages/mcp-server",
    "apps/api/src/application/documents/doc-tool-transport.ts -> packages/mcp-server",
    "apps/api/src/application/generation/doc-delivery.ts -> packages/mcp-server",
    "apps/api/src/application/generation/service.ts -> packages/mcp-server",
    "apps/api/src/routes/doc-suggestions.ts -> packages/mcp-server",
    "apps/api/src/routes/editing.ts -> packages/mcp-server",
    "apps/api/src/routes/v1/doc.ts -> packages/mcp-server",
    "apps/api/src/routes/v1/links.ts -> packages/mcp-server",
    "apps/api/src/routes/v1/scene.ts -> packages/mcp-server",
    "apps/api/src/routes/v1/generation.ts -> apps/api/src/mcp/backend.ts",
  ],
  "sql-in-routes": [],
};

test("the boundary exception list only shrinks", async () => {
  const current: Record<string, { file: string; imports: string }[]> = JSON.parse(
    await readFile(path.join(repoRoot, "scripts/boundary-exceptions.json"), "utf8"),
  );
  for (const [rule, entries] of Object.entries(current)) {
    const allowed = INITIAL_EXCEPTIONS[rule] ?? [];
    for (const entry of entries)
      assert.ok(allowed.includes(`${entry.file} -> ${entry.imports}`), `${rule} gained ${entry.file}`);
  }
});

test("check-boundaries passes on the current workspace", () => {
  const result = runChecker(repoRoot);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /check-boundaries: \d+ files?/);
});
