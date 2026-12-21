#!/usr/bin/env node

import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Pool } from "pg";

const DATABASE_URL = process.env.DATABASE_URL ?? "";
if (DATABASE_URL === "") {
  console.error("seed-doc-v2-fixture: set DATABASE_URL (for example with --env-file=.env.local)");
  process.exit(2);
}

const TITLE = "Synthetic Docs v2";
const OWNER_EMAIL = "e2e-owner@example.test";
const nodeIdOf = (value) => `n_${value.toString(16).padStart(32, "0")}`;

const state = {
  formatVersion: 2,
  kind: "doc",
  doc: {
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "heading",
        attrs: { nodeId: nodeIdOf(1), level: 1 },
        content: [{ type: "text", text: TITLE }],
      },
      {
        type: "paragraph",
        attrs: { nodeId: nodeIdOf(2) },
        content: [{ type: "text", text: "Synthetic paragraph for Docs v2 verification." }],
      },
      {
        type: "heading",
        attrs: { nodeId: nodeIdOf(3), level: 2 },
        content: [{ type: "text", text: "Details" }],
      },
      {
        type: "paragraph",
        attrs: { nodeId: nodeIdOf(4) },
        content: [{ type: "text", text: "Synthetic details paragraph." }],
      },
      {
        type: "mathBlock",
        attrs: { nodeId: nodeIdOf(5), source: "x^2" },
      },
    ],
  },
};

const seedPath = path.resolve(".runtime", "e2e-seed.json");
const recordSeed = (artifactId) => {
  mkdirSync(path.dirname(seedPath), { recursive: true });
  const seed = existsSync(seedPath)
    ? JSON.parse(readFileSync(seedPath, "utf8"))
    : { owner: OWNER_EMAIL, artifacts: {} };
  seed.artifacts = { ...seed.artifacts, [TITLE]: artifactId };
  writeFileSync(seedPath, `${JSON.stringify(seed, null, 2)}\n`);
};

const pool = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
try {
  const users = await pool.query(`select "id" from "user" where "email" = $1 limit 1`, [OWNER_EMAIL]);
  const ownerId = users.rows[0]?.id;
  if (typeof ownerId !== "string")
    throw new Error("the e2e owner does not exist; run scripts/seed-e2e.mjs after serve first");

  const existing = await pool.query(
    `select "id" from artifacts where "ownerId" = $1 and "title" = $2 and "deletedAt" is null limit 1`,
    [ownerId, TITLE],
  );
  const previousId = existing.rows[0]?.id;
  if (typeof previousId === "string") {
    await pool.query(`delete from artifacts where "id" = $1`, [previousId]);
  }
  const artifactId = typeof previousId === "string" ? previousId : randomUUID();
  const revisionId = randomUUID();
  const bytes = Buffer.from(JSON.stringify(state), "utf8");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const storageKey = `artifacts/seed-${artifactId}`;
  const storageEnv = [
    "ARTIFLOW_S3_ENDPOINT",
    "ARTIFLOW_S3_BUCKET",
    "ARTIFLOW_S3_ACCESS_KEY_ID",
    "ARTIFLOW_S3_SECRET_ACCESS_KEY",
  ];
  if (storageEnv.every((name) => (process.env[name] ?? "").trim() !== "")) {
    const s3 = new S3Client({
      endpoint: process.env.ARTIFLOW_S3_ENDPOINT,
      region: (process.env.ARTIFLOW_S3_REGION ?? "us-east-1").trim() || "us-east-1",
      forcePathStyle: process.env.ARTIFLOW_S3_FORCE_PATH_STYLE === "1",
      credentials: {
        accessKeyId: process.env.ARTIFLOW_S3_ACCESS_KEY_ID,
        secretAccessKey: process.env.ARTIFLOW_S3_SECRET_ACCESS_KEY,
      },
    });
    try {
      await s3.send(
        new PutObjectCommand({
          Bucket: process.env.ARTIFLOW_S3_BUCKET,
          Key: storageKey,
          Body: bytes,
          ContentType: "application/json",
        }),
      );
    } finally {
      s3.destroy();
    }
  } else {
    console.error("seed-doc-v2-fixture: S3 is not configured; pinned public links cannot read the revision bytes");
  }
  await pool.query(`insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, $3, 'markdown')`, [
    artifactId,
    ownerId,
    TITLE,
  ]);
  await pool.query(
    `insert into "artifactRevisions" ("id", "artifactId", "tabId", "revision", "formatVersion", "seqFrom", "seqTo", "sizeBytes", "sha256", "storageKey")
     values ($1, $2, 'main', 1, 2, 0, 0, $3, $4, $5)`,
    [revisionId, artifactId, bytes.length, sha256, storageKey],
  );
  await pool.query(`update artifacts set "currentRevisionId" = $1, "observedSizeBytes" = $2 where id = $3`, [
    revisionId,
    bytes.length,
    artifactId,
  ]);

  await pool.query(
    `insert into "documentTabs" ("artifactId", "tabId", "name", "position", "currentRevisionId") values ($1, 'main', 'Main', 0, $2)
     on conflict ("artifactId", "tabId") do update set "name" = excluded."name", "position" = excluded."position", "currentRevisionId" = excluded."currentRevisionId"`,
    [artifactId, revisionId],
  );
  await pool.query(
    `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "anchors", "anchorMap", "protectedNodes")
     values ($1, 'main', 0, 2, $2::jsonb, '[]'::jsonb, '{}'::jsonb, '[]'::jsonb)
     on conflict ("artifactId", "tabId") do update set
       "seq" = excluded."seq",
       "formatVersion" = excluded."formatVersion",
       "state" = excluded."state",
       "anchors" = excluded."anchors",
       "anchorMap" = excluded."anchorMap",
       "protectedNodes" = excluded."protectedNodes"`,
    [artifactId, JSON.stringify(state)],
  );
  recordSeed(artifactId);
  console.log(artifactId);
} finally {
  await pool.end().catch(() => undefined);
}
