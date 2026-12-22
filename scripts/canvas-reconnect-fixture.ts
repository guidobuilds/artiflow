import { randomUUID } from "node:crypto";

import { diffSceneOperations } from "@artiflow/domain/scene-operations";
import { SCENE_FORMAT_VERSION, sceneBytes, type Scene } from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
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
import { applyOperationsAndFreeze, openDraft, publish } from "../apps/api/src/application/documents/service.ts";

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

const HOME_HTML =
  '<!doctype html>\n<html><head><title>Home</title></head><body><main><h1 id="hero">Reconnect</h1><p id="lead">Local edits stay here</p></main></body></html>';
const scene = (): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-fixture", name: "Fixture" }],
    frames: [
      {
        id: "frame-html",
        name: "Home",
        x: 40,
        y: 40,
        w: 320,
        h: 240,
        page: "page-fixture",
        html: HOME_HTML,
        mode: "fluid",
      },
      {
        id: "frame-plain",
        name: "Notes",
        x: 400,
        y: 40,
        w: 320,
        h: 240,
        page: "page-fixture",
        nodes: [{ id: "node-plain", type: "rect", x: 16, y: 16, w: 120, h: 64, fill: "#e5e7eb" }],
      },
    ],
  }) as unknown as Scene;

const movedHead = (current: Scene): Scene =>
  ({
    ...current,
    frames: current.frames.map((frame) => (frame.id === "frame-plain" ? { ...frame, x: (frame.x ?? 0) + 40 } : frame)),
  }) as unknown as Scene;

const seed = async (): Promise<void> => {
  const ownerId = required(flag("owner"), "the owner user id (--owner)");
  const title = flag("title") ?? "Reconnect fixture";
  const handle = database();
  const artifacts = artifactStore();
  const written = await writeArtifact({
    database: handle,
    artifactStore: artifacts,
    ownerId,
    bytes: sceneBytes(scene()),
    kind: "canvas",
    title,
  });
  if (!written.ok) throw new Error(`the fixture could not be written: ${written.kind} ${written.reason}`);
  const artifactId = written.value.artifactId;
  const store = drizzleDocumentStore(handle);
  const opened = await openDraft({ store, artifactStore: artifacts, artifactId });
  if (!opened.ok) throw new Error(`the fixture draft could not be opened: ${opened.kind} ${opened.reason}`);
  const frozen = await publish({ store, artifactStore: artifacts, artifactId });
  const db = handle.db;
  const alreadyPublished = !frozen.ok && frozen.reason === "no_pending_operations";
  if (!frozen.ok && !alreadyPublished)
    throw new Error(`the fixture baseline could not be published: ${frozen.kind} ${frozen.reason}`);
  const [draft] = await db.select().from(documentDrafts).where(eq(documentDrafts.artifactId, artifactId)).limit(1);

  console.log("canvas reconnect fixture: an isolated canvas with one artboard, seeded and published");
  console.log(`artifact:        ${artifactId}`);
  console.log(`baseline seq:    ${draft?.seq ?? opened.value.seq}`);
  console.log(`revision:        ${written.value.revisionNumber} (${written.value.revisionId})`);
  console.log(`scene sha256:    ${sceneArtboardDigest(HOME_HTML).slice(0, 16)} (artboard frame-html)`);
  console.log(`second frame:    frame-plain (a plain canvas frame, no artboard)`);
  console.log("");
  console.log("Steps for the independent pass, in this order:");
  console.log(`  1. Open /canvas/${artifactId} in two browser tabs, same account, while the fixture stays seeded.`);
  console.log("  2. In tab A move the plain frame and type in the artboard text. Do not wait for the save.");
  console.log("  3. Take tab A offline (network throttling, not a reload). Focus tab A so the scene refetches.");
  console.log("     Expect: the editor stays open with both edits on screen, the top bar says no connection");
  console.log("     and offers Retry. Nothing is discarded and no request is replayed yet.");
  console.log("  4. Bring tab A back and press Retry.");
  console.log("     Expect: the refetch answers on the same base, the pending scene save and the artboard");
  console.log("     edit resume with their original identity, and no operation is applied twice.");
  console.log(
    `     Check with: bun scripts/canvas-reconnect-fixture.ts verify --artifact ${artifactId} --expect resumed`,
  );
  console.log(
    `  5. In tab B save the plain frame through the same endpoint, then run: bun scripts/canvas-reconnect-fixture.ts move-head --artifact ${artifactId} --author ${ownerId}`,
  );
  console.log("     Expect: tab B's save lands and the head sequence advances.");
  console.log("  6. Focus tab A again so it refetches the newer head with local edits pending.");
  console.log("     Expect: saving pauses, the top bar offers Keep in this tab or Load from server, and no");
  console.log("     write reaches the server while the decision is open.");
  console.log("  7. Choose Keep in this tab. Expect: the local work stays on screen and saving stays paused.");
  console.log("  8. Choose Load from server, confirm, and while the confirmation is open block the network.");
  console.log("     Expect: the failed read keeps the local scene and the pending artboard edit, and Retry returns.");
  console.log("  9. Unblock the network, press Retry, then Load from server again and confirm.");
  console.log("     Expect: the server version replaces the canvas only after a valid read, and the interior");
  console.log("     queue is empty afterwards instead of being cleared on the failed attempt.");
  console.log(
    `     Check with: bun scripts/canvas-reconnect-fixture.ts verify --artifact ${artifactId} --expect loaded`,
  );
  console.log("");
  console.log(`request id to reuse by hand: ${randomUUID()}`);
};

const moveHead = async (): Promise<void> => {
  const artifactId = required(flag("artifact"), "the artifact id (--artifact)");
  const authorId = required(flag("author"), "the author user id (--author)");
  const handle = database();
  const store = drizzleDocumentStore(handle);
  const db = handle.db;
  const [draft] = await db.select().from(documentDrafts).where(eq(documentDrafts.artifactId, artifactId)).limit(1);
  if (draft === undefined) throw new Error(`no draft for ${artifactId}`);
  const current = (draft.state as { scene?: Scene } | undefined)?.scene;
  if (current === undefined) throw new Error(`the draft of ${artifactId} carries no scene`);
  const next = movedHead(current);
  const applied = await applyOperationsAndFreeze({
    store,
    artifactStore: artifactStore(),
    artifactId,
    authorKind: "person",
    authorId,
    baseSeq: draft.seq,
    idempotencyKey: randomUUID(),
    ops: diffSceneOperations(current, next),
  });
  if (!applied.ok) throw new Error(`the head could not be moved: ${applied.kind} ${applied.reason}`);
  console.log(`artifact:  ${artifactId}`);
  console.log(`base seq:  ${draft.seq}`);
  console.log(`new seq:   ${applied.value.seq}`);
  console.log(`published: ${applied.value.publish}`);
};

type DraftState = { scene?: { frames?: { id?: string; x?: number }[] } };

const verify = async (): Promise<void> => {
  const artifactId = required(flag("artifact"), "the artifact id (--artifact)");
  const expect = flag("expect") ?? "resumed";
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
  const keys = operations.map((row) => row.idempotencyKey);
  const checks: Array<[string, boolean, string]> = [
    [
      "every operation row belongs to the draft",
      operations.every((row) => row.seq <= draftSeq),
      `operations: ${operations.length}, draft seq: ${draftSeq}`,
    ],
    [
      "no operation was applied twice",
      new Set(keys).size === keys.length,
      `operation keys: ${keys.length}, distinct: ${new Set(keys).size}`,
    ],
  ];
  if (expect === "loaded") {
    checks.push([
      "the draft is the server version",
      draftSeq <= artifact.publishedSeq,
      `seq ${draftSeq} <= published ${artifact.publishedSeq}`,
    ]);
  }
  if (expect === "resumed") {
    checks.push(["the resumed draft was stored", draft !== undefined && draftSeq > 0, `draft seq: ${draftSeq}`]);
  }
  let failed = 0;
  for (const [name, passed, detail] of checks) {
    if (!passed) failed += 1;
    console.log(`${passed ? "PASS" : "FAIL"}  ${name} (${detail})`);
  }
  console.log("");
  console.log(
    `artifact ${artifactId}: publishedSeq=${artifact.publishedSeq} draftSeq=${draftSeq} revisions=${revisions.length}`,
  );
  console.log(`frames in the stored scene: ${state?.scene?.frames?.length ?? "none"}`);
  if (failed > 0) process.exitCode = 1;
};

const main = async (): Promise<void> => {
  if (command === "seed") return seed();
  if (command === "move-head") return moveHead();
  if (command === "verify") return verify();
  console.log("usage: bun scripts/canvas-reconnect-fixture.ts seed --owner <userId>");
  console.log("       bun scripts/canvas-reconnect-fixture.ts move-head --artifact <artifactId> --author <userId>");
  console.log("       bun scripts/canvas-reconnect-fixture.ts verify --artifact <artifactId> --expect resumed|loaded");
  process.exitCode = 2;
};

await main();
