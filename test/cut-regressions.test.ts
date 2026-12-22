import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

import { generationStartInputSchema } from "@artiflow/mcp-server/generation-tools";
import { startGeneration } from "../apps/api/src/application/generation/service.ts";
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
  const forbidden = ["doc__", "collab:v2:state", "collab:v2:load", 'kind: "markdown"'];
  const sources = [
    "apps/api/src/collab/rooms.ts",
    "apps/api/src/routes/editing.ts",
    "apps/api/src/routes/v1/doc.ts",
    "packages/mcp-server/src/server.ts",
    ...readdirSync(new URL("../packages/mcp-server/src/tools", import.meta.url)).map(
      (name) => `packages/mcp-server/src/tools/${name}`,
    ),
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

test("the migration keeps old rows inert and enforces the cut only on new writes", () => {
  const sql = read("drizzle/0046_docs_architecture_cut.sql");
  const kindDrop = sql.indexOf('DROP CONSTRAINT "artifacts_kind_check"');
  const kindAdd = sql.indexOf('ADD CONSTRAINT "artifacts_kind_check"', kindDrop);
  assert.ok(kindDrop >= 0 && kindDrop < kindAdd, "drop the old check before adding the new one");
  assert.equal(sql.includes("legacy-markdown"), false, "no tombstone kind is introduced");
  assert.equal(/UPDATE "artifacts" SET "kind"/.test(sql), false, "old artifacts are never converted");
  assert.equal(/UPDATE "generationSessions" SET "kind"/.test(sql), false, "old sessions stay inert");
  assert.equal(/UPDATE "generationBatches" SET "kind"/.test(sql), false, "old batches stay inert");
  assert.equal(/UPDATE "artifactEditAnnouncements" SET "kind"/.test(sql), false, "old announcements stay inert");
  assert.ok(
    sql.includes(
      "ADD CONSTRAINT \"artifacts_kind_check\" CHECK (\"kind\" in ('html', 'doc', 'canvas', 'deck', 'markdown')) NOT VALID;",
    ),
    "the check keeps historical markdown rows valid while the write guard closes new ones",
  );
  assert.ok(sql.includes('CREATE TRIGGER "artifacts_kind_write_guard"'));
  assert.ok(sql.includes('CREATE TRIGGER "artifactComments_anchor_kind_write_guard"'));
  assert.ok(
    sql.includes("ADD CONSTRAINT \"generationSessions_kind_check\" CHECK (\"kind\" in ('doc', 'canvas')) NOT VALID;"),
  );
  assert.ok(sql.includes('DROP TABLE "documentConversionMaps"'));
  assert.ok(sql.includes('ALTER COLUMN "formatVersion" SET DEFAULT 2'));
});

test("the editor rejects unsupported artifact types with a generic error and keeps DocEditorPage for Docs", () => {
  const page = read("apps/dashboard/src/doc/EditorPage.tsx");
  assert.match(page, /This document type is not supported by the document editor\./);
  assert.match(page, /This document uses a format the editor does not support\./);
  assert.match(page, /<DocEditorPage/);
  assert.equal(/legacy Markdown/i.test(page), false);
});

test("obsolete kinds stay out of HTML rendering and cannot be overwritten through commit paths", async () => {
  const { writeArtifact } = await import("../apps/api/src/application/commit-flow.ts");
  const { setRevisionCas } = await import("../apps/api/src/application/commits.ts");
  const { wireNameFor } = await import("@artiflow/domain/kinds");
  assert.equal(wireNameFor("markdown"), "unknown");
  assert.equal(wireNameFor("pptx"), "unknown");
  for (const kind of ["html", "doc", "canvas", "deck"]) assert.equal(wireNameFor(kind), kind);

  const artifactId = "11111111-1111-4111-8111-111111111111";
  const ownerId = "owner-1";
  const kinds = ["markdown", "pptx"];
  for (const existingKind of kinds) {
    let storageWrites = 0;
    let revisionInserts = 0;
    const selectChain = () => {
      const query = Promise.resolve().then(() => [
        {
          currentRevisionId: "55555555-5555-4555-8555-555555555555",
          observedSizeBytes: 8,
          deletedAt: null,
          kind: existingKind,
          revisionCount: 1,
          ownerId,
        },
      ]) as Promise<unknown[]> & Record<string, unknown>;
      for (const name of ["select", "from", "leftJoin", "where", "groupBy", "for", "limit"]) query[name] = () => query;
      return query;
    };
    const db = {
      select: selectChain,
      insert: () => {
        revisionInserts += 1;
        throw new Error("must not insert a revision");
      },
      update: () => {
        throw new Error("must not update an artifact");
      },
      transaction: async (run: (tx: unknown) => Promise<unknown>) => run(db),
    };
    const artifactStore = {
      putRevisionAtKey: async () => {
        storageWrites += 1;
        throw new Error("must not write storage");
      },
    };
    const written = await writeArtifact({
      database: { db } as never,
      artifactStore: artifactStore as never,
      ownerId,
      bytes: new TextEncoder().encode("<p>x</p>"),
      artifactId,
      expectedRevisionId: "55555555-5555-4555-8555-555555555555",
    });
    assert.deepEqual(
      written,
      { ok: false, kind: "validation", reason: "unknown_artifact_kind" },
      `writeArtifact refuses ${existingKind}`,
    );
    assert.equal(storageWrites, 0, "storage is untouched");
    assert.equal(revisionInserts, 0, "no revision is recorded");
    const cas = await setRevisionCas(db as never, {
      artifactId,
      ownerId,
      expectedRevisionId: "55555555-5555-4555-8555-555555555555",
      next: {
        revision: 2,
        sizeBytes: 4,
        sha256: "a".repeat(64),
        storageKey: "artifacts/x",
        observedSizeBytes: 4,
      },
    });
    assert.deepEqual(
      cas,
      {
        ok: false,
        kind: "validation",
        reason: "unknown_artifact_kind",
        currentRevisionId: null,
      },
      `setRevisionCas refuses ${existingKind}`,
    );
    assert.equal(revisionInserts, 0);
  }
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
