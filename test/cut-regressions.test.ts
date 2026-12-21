import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { generationStartInputSchema } from "@artiflow/mcp-server/generation-tools";
import { startGeneration } from "../apps/api/src/domain/generation/service.ts";
import { createDocWorld } from "./helpers/doc-world.ts";

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("generation_start defaults to a structured Doc at the schema and service layers", async () => {
  const parsed = generationStartInputSchema.parse({ title: "Defaults", idempotencyKey: "schema-default-kind" });
  assert.equal(parsed.kind, "doc");
  const world = createDocWorld();
  const started = await startGeneration(world.ports as never, {
    ownerId: "owner-a",
    idempotencyKey: "service-default-kind",
    title: "Defaults",
  });
  assert.equal(started.ok, true, JSON.stringify(started));
  if (started.ok) assert.equal(started.value.kind, "doc");
});

test("the cut leaves no legacy wire codes, collab v2 origins or markdown kind writes", () => {
  const forbidden = [
    "doc__",
    "collab:v2:state",
    "collab:v2:load",
    'kind: "markdown"',
  ];
  const sources = [
    "apps/api/src/collab/rooms.ts",
    "apps/api/src/routes/editing.ts",
    "apps/api/src/routes/v1/doc.ts",
    "packages/mcp-server/src/server.ts",
    "packages/contracts/src/comments.ts",
    "packages/plugin-core/src/api.ts",
    "plugins/opencode/src/tool-definitions.ts",
  ];
  for (const file of sources) {
    const content = read(file);
    for (const term of forbidden) assert.equal(content.includes(term), false, `${file} still carries ${term}`);
  }
  assert.equal(read("apps/api/src/collab/rooms.ts").includes('mode: "v1"'), false);
});

test("the migration retags legacy rows after dropping old checks and before adding the new ones", () => {
  const sql = read("drizzle/0046_docs_architecture_cut.sql");
  const kindRetag = sql.indexOf('UPDATE "artifacts" SET "kind" = \'legacy-markdown\' WHERE "kind" = \'markdown\'');
  const kindDrop = sql.lastIndexOf('DROP CONSTRAINT "artifacts_kind_check"', kindRetag);
  const kindAdd = sql.indexOf('ADD CONSTRAINT "artifacts_kind_check"', kindRetag);
  assert.ok(kindDrop >= 0 && kindDrop < kindRetag && kindRetag < kindAdd, "retag between drop and add");
  assert.ok(sql.includes('DROP TABLE "documentConversionMaps"'));
  assert.ok(sql.includes('ADD CONSTRAINT "artifacts_kind_check" CHECK ("kind" in (\'html\', \'doc\', \'canvas\', \'deck\', \'legacy-markdown\'))'));
  assert.ok(sql.includes('ALTER COLUMN "formatVersion" SET DEFAULT 2'));
});

test("the editor names a legacy Markdown artifact explicitly instead of treating it as HTML", () => {
  const page = read("apps/dashboard/src/EditorPage.tsx");
  assert.match(page, /legacy Markdown document from an earlier version/);
  assert.match(page, /kept unchanged and cannot be opened in this editor/);
  assert.match(page, /<DocEditorPage/);
});

test("the e2e seed creates structured Docs through import and anchors comments to Doc nodes", () => {
  const seed = read("scripts/seed-e2e.mjs");
  assert.match(seed, /\/api\/artifacts\/import/);
  assert.match(seed, /formatVersion: 2/);
  assert.match(seed, /targetKind: "block"/);
  assert.match(seed, /kind: "doc"/);
  assert.equal(seed.includes("/document-view"), false);
  assert.equal(seed.includes("saveDocument"), false);
});
