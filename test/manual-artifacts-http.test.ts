import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Hono } from "hono";

import {
  createManualArtifactsApp,
  type ManualArtifactWriteInput,
  type ManualArtifactWriteResult,
  type ManualArtifactsOptions,
} from "../apps/api/src/routes/manual-artifacts.ts";
import { BLANK_ARTBOARD_HTML, readScene } from "../packages/domain/src/scene/scene.ts";

const ORIGIN = "http://localhost";
const JSON_TYPE = { "content-type": "application/json" };
const SESSION = { ...JSON_TYPE, origin: ORIGIN };

const auth = (userId: string | null): ManualArtifactsOptions["auth"] =>
  ({
    api: {
      getSession: async () => (userId === null ? null : { user: { id: userId }, session: { id: "session-one" } }),
    },
  }) as unknown as ManualArtifactsOptions["auth"];

const deterministicIds = (): (() => string) => {
  let next = 0;
  return () => {
    next += 1;
    return `manual-id-${next}`;
  };
};

type Wiring = { userId?: string | null; result?: ManualArtifactWriteResult };
type DocWriteInput = { ownerId: string; title: string; state?: unknown };

const harness = (wiring: Wiring = {}) => {
  const userId = wiring.userId === undefined ? "user-owner" : wiring.userId;
  const calls: ManualArtifactWriteInput[] = [];
  const docCalls: DocWriteInput[] = [];
  const writer = async (input: ManualArtifactWriteInput): Promise<ManualArtifactWriteResult> => {
    calls.push(input);
    return wiring.result ?? { ok: true, artifactId: "artifact-one", revisionId: "revision-one" };
  };
  const docWriter = async (input: DocWriteInput): Promise<ManualArtifactWriteResult> => {
    docCalls.push(input);
    return wiring.result ?? { ok: true, artifactId: "artifact-one", revisionId: "revision-one" };
  };
  const app = new Hono();
  app.route(
    "/",
    createManualArtifactsApp({
      auth: auth(userId),
      publicOrigin: ORIGIN,
      writer,
      docWriter,
      newId: deterministicIds(),
    }),
  );
  const create = async (init: RequestInit = {}): Promise<{ status: number; body: unknown; text: string }> => {
    const response = await app.request("/api/artifacts/new", { method: "POST", ...init });
    const text = await response.text();
    const parsed = ((): unknown => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return null;
      }
    })();
    return { status: response.status, body: parsed, text };
  };
  return { create, calls, docCalls };
};

const decoder = new TextDecoder("utf-8", { fatal: true });

test("creating an artifact without a session is refused before anything is written", async () => {
  const { create, calls } = harness({ userId: null });
  const refusal = await create({ headers: SESSION, body: JSON.stringify({ kind: "doc" }) });
  assert.equal(refusal.status, 401);
  assert.deepEqual(refusal.body, { error: "unauthorized" });
  assert.equal(calls.length, 0);
});

test("creating an artifact from a foreign origin is refused", async () => {
  const { create, calls } = harness();
  const refusal = await create({
    headers: { ...JSON_TYPE, origin: "http://127.0.0.1:1" },
    body: JSON.stringify({ kind: "doc" }),
  });
  assert.equal(refusal.status, 403);
  assert.deepEqual(refusal.body, { error: "origin_not_allowed" });
  assert.equal(calls.length, 0);
});

test("creating an artifact from a non-json request is refused", async () => {
  const { create, calls } = harness();
  const refusal = await create({
    headers: { origin: ORIGIN, "content-type": "text/plain" },
    body: JSON.stringify({ kind: "doc" }),
  });
  assert.equal(refusal.status, 415);
  assert.deepEqual(refusal.body, { error: "json_content_type_required" });
  assert.equal(calls.length, 0);
});

test("an artifact kind the manual route does not create is refused as an invalid kind", async () => {
  const { create, calls } = harness();
  const seats = [JSON.stringify({ kind: "deck" }), JSON.stringify({}), "not json at all"];
  for (const body of seats) {
    const refusal = await create({ headers: SESSION, body });
    assert.equal(refusal.status, 400, `${body} is refused`);
    assert.deepEqual(refusal.body, { error: "invalid_kind" }, `${body} names the invalid kind`);
  }
  assert.equal(calls.length, 0);
});

test("a manual document is created with its untitled heading and answered with 201", async () => {
  const { create, calls, docCalls } = harness();
  const created = await create({ headers: SESSION, body: JSON.stringify({ kind: "doc" }) });
  assert.equal(created.status, 201);
  assert.deepEqual(created.body, {
    artifactId: "artifact-one",
    kind: "doc",
    title: "Untitled document",
    revisionId: "revision-one",
  });
  assert.equal(calls.length, 0);
  assert.equal(docCalls.length, 1);
  const written = docCalls[0];
  assert.equal(written?.ownerId, "user-owner");
  assert.equal(written?.title, "Untitled document");
});

test("a manual design is created as one blank fixed artboard and answered with 201", async () => {
  const { create, calls } = harness();
  const created = await create({ headers: SESSION, body: JSON.stringify({ kind: "canvas" }) });
  assert.equal(created.status, 201);
  assert.deepEqual(created.body, {
    artifactId: "artifact-one",
    kind: "canvas",
    title: "Untitled design",
    revisionId: "revision-one",
  });
  assert.equal(calls.length, 1);
  const written = calls[0];
  assert.equal(written?.ownerId, "user-owner");
  assert.equal(written?.kind, "canvas");
  assert.equal(written?.title, "Untitled design");
  const scene = readScene(decoder.decode(written?.bytes));
  assert.equal(scene.ok, true, scene.ok ? "" : JSON.stringify(scene));
  if (!scene.ok) return;
  assert.equal(scene.value.pages?.length, 1);
  assert.equal(scene.value.frames.length, 1);
  assert.equal(scene.value.frames[0]?.html, BLANK_ARTBOARD_HTML);
  assert.equal(scene.value.frames[0]?.mode, "fixed");
  assert.deepEqual(scene.value.frames[0]?.page, scene.value.pages?.[0]?.id);
});

test("a writer refusal is answered with its own status and never as a created artifact", async () => {
  const seats: Array<{ result: ManualArtifactWriteResult; status: number; error: string }> = [
    {
      result: { ok: false, kind: "validation", reason: "not_valid_utf8_markdown" },
      status: 400,
      error: "not_valid_utf8_markdown",
    },
    { result: { ok: false, kind: "conflict", reason: "kind_mismatch" }, status: 409, error: "conflict" },
    {
      result: { ok: false, kind: "concurrent_commit", reason: "revision_moved" },
      status: 409,
      error: "concurrent_commit",
    },
    {
      result: { ok: false, kind: "too_large", reason: "payload_exceeds_artifact_cap" },
      status: 413,
      error: "too_large",
    },
    { result: { ok: false, kind: "storage", reason: "put_failed" }, status: 500, error: "storage" },
  ];
  for (const seat of seats) {
    const { create, docCalls } = harness({ result: seat.result });
    const failed = await create({ headers: SESSION, body: JSON.stringify({ kind: "doc" }) });
    assert.equal(failed.status, seat.status, `${seat.result.ok ? "" : seat.result.kind} maps to ${seat.status}`);
    assert.deepEqual(failed.body, { error: seat.error });
    assert.equal(docCalls.length, 1);
    assert.equal((failed.body as Record<string, unknown>).artifactId, undefined);
  }
});

test("an oversized creation body is refused before any starter is built", async () => {
  const { create, calls } = harness();
  const refusal = await create({
    headers: SESSION,
    body: JSON.stringify({ kind: "doc", pad: "x".repeat(9 * 1024) }),
  });
  assert.equal(refusal.status, 413);
  assert.deepEqual(refusal.body, { error: "too_large" });
  assert.equal(calls.length, 0);
});

test("the api app mounts the manual route before the library catch-all", () => {
  const source = readFileSync(new URL("../apps/api/src/app.ts", import.meta.url), "utf8");
  const manual = source.indexOf("createManualArtifactsApp({");
  const library = source.indexOf("createLibraryApp({");
  assert.notEqual(manual, -1);
  assert.notEqual(library, -1);
  assert.ok(manual < library, "library.ts ends with app.all('/api/artifacts/*'), so it must be mounted last");
});
