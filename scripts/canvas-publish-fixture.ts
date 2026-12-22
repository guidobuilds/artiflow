import { createHash, randomUUID } from "node:crypto";

import { SCENE_FORMAT_VERSION, sceneBytes, type Scene } from "@artiflow/domain/scene";
import { and, eq } from "drizzle-orm";

import { createDatabase } from "../apps/api/src/adapters/postgres/db/client.ts";
import {
  artifactRevisions,
  artifacts,
  documentDrafts,
  documentOperations,
} from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import { createStorage } from "../apps/api/src/adapters/storage/client.ts";
import { S3Driver } from "../apps/api/src/adapters/storage/s3-driver.ts";
import { ArtifactStore } from "../apps/api/src/application/storage/artifact-store.ts";
import { writeArtifact } from "../apps/api/src/application/commit-flow.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { publish } from "../apps/api/src/application/documents/service.ts";

const args = process.argv.slice(2);
const command = args[0] ?? "";

const flag = (name: string): string | undefined => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};

const setting = (flagName: string, envName: string, fallback?: string): string | undefined =>
  flag(flagName) ?? process.env[envName] ?? fallback;

const required = (value: string | undefined, description: string): string => {
  if (value === undefined || value === "")
    throw new Error(`${description} is required: pass the flag or set the matching environment variable`);
  return value;
};

const database = () =>
  createDatabase(
    required(setting("database", "DATABASE_URL"), "the PostgreSQL connection string (--database / DATABASE_URL)"),
  );

const storage = () =>
  createStorage({
    endpoint: required(setting("endpoint", "S3_ENDPOINT"), "the storage endpoint (--endpoint / S3_ENDPOINT)"),
    region: setting("region", "S3_REGION", "garage") as string,
    bucket: required(setting("bucket", "S3_BUCKET"), "the storage bucket (--bucket / S3_BUCKET)"),
    accessKeyId: required(
      setting("access-key", "S3_ACCESS_KEY_ID"),
      "the storage access key (--access-key / S3_ACCESS_KEY_ID)",
    ),
    secretAccessKey: required(
      setting("secret-key", "S3_SECRET_ACCESS_KEY"),
      "the storage secret (--secret-key / S3_SECRET_ACCESS_KEY)",
    ),
    forcePathStyle: true,
  });

const artifactStore = (): ArtifactStore => new ArtifactStore(new S3Driver(storage()));

const scene = (): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-fixture", name: "Fixture" }],
    frames: [
      {
        id: "frame-a",
        name: "Card A",
        x: 40,
        y: 40,
        w: 320,
        h: 200,
        page: "page-fixture",
        nodes: [{ id: "node-a", type: "rect", x: 16, y: 16, w: 120, h: 64, fill: "#e5e7eb" }],
      },
      {
        id: "frame-b",
        name: "Card B",
        x: 400,
        y: 40,
        w: 320,
        h: 200,
        page: "page-fixture",
        nodes: [{ id: "node-b", type: "rect", x: 16, y: 16, w: 120, h: 64, fill: "#e5e7eb" }],
      },
    ],
  }) as unknown as Scene;

const seed = async (): Promise<void> => {
  const ownerId = required(flag("owner"), "the owner user id (--owner)");
  const title = flag("title") ?? "Publish fixture";
  const db = database();
  const bytes = sceneBytes(scene());
  const artifacts = artifactStore();
  const written = await writeArtifact({
    database: db,
    artifactStore: artifacts,
    ownerId,
    bytes,
    kind: "canvas",
    title,
  });
  if (!written.ok) throw new Error(`the fixture could not be written: ${written.kind} ${written.reason}`);
  const artifactId = written.value.artifactId;
  const frozen = await publish({ store: drizzleDocumentStore(db), artifactStore: artifacts, artifactId });
  const alreadyPublished = !frozen.ok && frozen.reason === "no_pending_operations";
  if (!frozen.ok && !alreadyPublished)
    throw new Error(`the fixture baseline could not be published: ${frozen.kind} ${frozen.reason}`);
  console.log(`artifact:      ${artifactId}`);
  console.log(`revision:      ${written.value.revisionNumber} (${written.value.revisionId})`);
  console.log(`published seq: ${frozen.ok ? frozen.value.publishedSeq : "already published"}`);
  console.log(`scene sha256:  ${createHash("sha256").update(bytes).digest("hex")}`);
  console.log("");
  console.log("Next, in this order:");
  console.log(`  1. Open the canvas: /canvas/${artifactId}`);
  console.log("  2. Move an artboard and wait for the save. Expect a stored draft and a pending publish.");
  console.log("  3. docker compose stop garage");
  console.log("  4. Move another artboard and save again.");
  console.log("     Expect HTTP 200 with seq advanced, publishedSeq unchanged and publish=failed.");
  console.log("  5. Retry the same save. Expect the same requestId replayed, no duplicate operation.");
  console.log("  6. docker compose start garage, retry once more, then run:");
  console.log(`     bun scripts/canvas-publish-fixture.ts verify --artifact ${artifactId} --expect recovered`);
  console.log("");
  console.log(`Deterministic request id to reuse by hand: ${randomUUID()}`);
};

type DraftState = { seq: number; scene?: { frames?: unknown[] } };

const verify = async (): Promise<void> => {
  const artifactId = required(flag("artifact"), "the artifact id (--artifact)");
  const expect = flag("expect") ?? "recovered";
  const db = database().db;
  const [artifact] = await db.select().from(artifacts).where(eq(artifacts.id, artifactId)).limit(1);
  if (artifact === undefined) throw new Error(`no artifact ${artifactId}`);
  const [draft] = await db.select().from(documentDrafts).where(eq(documentDrafts.artifactId, artifactId)).limit(1);
  const revisions = await db.select().from(artifactRevisions).where(eq(artifactRevisions.artifactId, artifactId));
  const operations = await db
    .select()
    .from(documentOperations)
    .where(and(eq(documentOperations.artifactId, artifactId)));
  const state = draft?.state as DraftState | undefined;
  const draftSeq = draft?.seq ?? artifact.publishedSeq;
  const frames = state?.scene?.frames?.length ?? 0;
  const checks: Array<[string, boolean, string]> = [
    [
      "every operation row belongs to the draft",
      operations.every((row) => row.seq <= draftSeq),
      `operations: ${operations.length}, draft seq: ${draftSeq}`,
    ],
  ];
  if (expect === "failed") {
    checks.push(
      [
        "the draft is ahead of the published sequence",
        draft !== undefined && draftSeq > artifact.publishedSeq,
        `seq ${draftSeq} > ${artifact.publishedSeq}`,
      ],
      [
        "no revision describes the failed publish",
        revisions.every((revision) => revision.seqTo <= artifact.publishedSeq),
        `revisions: ${revisions.length}, newest seqTo: ${revisions.at(-1)?.seqTo ?? "none"}`,
      ],
    );
  } else {
    checks.push([
      "the draft is published",
      draftSeq <= artifact.publishedSeq,
      `seq ${draftSeq} <= ${artifact.publishedSeq}`,
    ]);
    if (draft !== undefined)
      checks.push(["the draft carries both artboards", frames === 2, `frames in the stored scene: ${frames}`]);
  }
  let failed = 0;
  for (const [name, passed, detail] of checks) {
    if (!passed) failed += 1;
    console.log(`${passed ? "PASS" : "FAIL"}  ${name} (${detail})`);
  }
  console.log("");
  console.log(`artifact ${artifactId}: publishedSeq=${artifact.publishedSeq} draftSeq=${draftSeq}`);
  if (failed > 0) process.exitCode = 1;
};

const main = async (): Promise<void> => {
  if (command === "seed") return seed();
  if (command === "verify") return verify();
  console.log("usage: bun scripts/canvas-publish-fixture.ts seed --owner <userId>");
  console.log("       bun scripts/canvas-publish-fixture.ts verify --artifact <artifactId> --expect failed|recovered");
  process.exitCode = 2;
};

await main();
