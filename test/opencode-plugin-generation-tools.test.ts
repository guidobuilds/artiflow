import assert from "node:assert/strict";
import test from "node:test";

import { Associations, type AssociationEvent } from "@artiflow/plugin-core/associations";
import { ArtifactRefusal, createArtifactApi, type ArtifactApi, type Refusal } from "@artiflow/plugin-core/core";
import {
  documentApplyInputSchema,
  executeArtifactTool,
  generationGetInputSchema,
  generationStartInputSchema,
  generationUpdateInputSchema,
  sceneApplyInputSchema,
} from "@artiflow/plugin-core/tools";
import { howtoAnswer } from "../plugins/opencode/src/howto.ts";
import { toolNameMap } from "../plugins/opencode/src/harness-text.ts";
import { toolDefinitions } from "../plugins/opencode/src/tool-definitions.ts";

const base = "https://artifacts.example";
const token = "access";
const artifactId = "a";

type Sent = { method: string; url: string; body: unknown; authorization: string | null };

function transport(replies: ((sent: Sent) => Response | Promise<Response>)[]) {
  const sent: Sent[] = [];
  const request: typeof fetch = async (url, init) => {
    const entry = {
      method: init?.method ?? "GET",
      url: String(url),
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      authorization: new Headers(init?.headers).get("authorization"),
    };
    sent.push(entry);
    const reply = replies[Math.min(sent.length - 1, replies.length - 1)];
    assert.ok(reply, "a reply must exist for every request");
    return reply(entry);
  };
  return { sent, request };
}

const apiOf = (request: typeof fetch) => createArtifactApi({ base, token, request });

const refusalOf = async (promise: Promise<unknown>): Promise<Refusal> => {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ArtifactRefusal, `expected a typed refusal, got ${String(error)}`);
    return error.body;
  }
  assert.fail("expected a refusal");
};

const reservation = (id: string, label: string) => ({ id, label, state: "pending" as const });

const snapshot = {
  sessionId: "session-1",
  artifactId,
  tabId: "main",
  kind: "markdown",
  title: "Informe",
  status: "active",
  activity: "working",
  currentIntent: null,
  progressSeq: 0,
  shareableSeq: 0,
  reservations: [reservation("b_intro", "Intro"), reservation("b_next", "Next")],
  createdAt: "2026-11-21T12:00:00.000Z",
  updatedAt: "2026-11-21T12:00:00.000Z",
  lastActivityAt: "2026-11-21T12:00:00.000Z",
  closedAt: null,
  draftSeq: 0,
  publishedSeq: 0,
  url: `${base}/artifact/${artifactId}`,
};

const batch = {
  ...snapshot,
  progressSeq: 1,
  shareableSeq: 1,
  contentSeq: 1,
  reservations: [reservation("b_intro", "Intro"), { ...reservation("b_next", "Next"), state: "completed" as const }],
  completedReservationIds: ["b_next"],
  remaining: ["b_intro"],
};

test("generation_start posts one v1 call and answers the snapshot with its url verbatim", async () => {
  const { sent, request } = transport([() => Response.json(snapshot, { status: 201 })]);
  const input = { title: "Informe", kind: "markdown" as const, outline: [{ label: "Intro" }], idempotencyKey: "key-1" };
  assert.deepEqual(await apiOf(request).generationStart(input), snapshot);
  assert.deepEqual(sent, [
    {
      method: "POST",
      url: `${base}/api/v1/artifacts/generation`,
      body: { title: "Informe", kind: "markdown", outline: [{ label: "Intro" }], idempotencyKey: "key-1" },
      authorization: `Bearer ${token}`,
    },
  ]);
});

test("generation_start omits kind and outline when they are absent", async () => {
  const { sent, request } = transport([() => Response.json(snapshot, { status: 201 })]);
  await apiOf(request).generationStart({ title: "Notas", idempotencyKey: "key-2" });
  assert.deepEqual(sent[0]?.body, { title: "Notas", idempotencyKey: "key-2" });
});

test("generation_get reads the artifact-scoped session route with an optional tab", async () => {
  const { sent, request } = transport([() => Response.json(snapshot), () => Response.json(snapshot)]);
  const api = apiOf(request);
  assert.deepEqual(await api.generationGet({ artifactId }), snapshot);
  assert.deepEqual(await api.generationGet({ artifactId, tabId: "notes" }), snapshot);
  assert.deepEqual(
    sent.map(({ method, url }) => ({ method, url })),
    [
      { method: "GET", url: `${base}/api/v1/artifacts/a/generation` },
      { method: "GET", url: `${base}/api/v1/artifacts/a/generation?tab=notes` },
    ],
  );
});

test("generation_update posts one atomic mutation with its key, guards and matching session", async () => {
  const updated = {
    ...snapshot,
    progressSeq: 1,
    currentIntent: { label: "Escribiendo", reservationId: "b_intro" },
    replayed: false,
    reservationsAdded: [],
    reservationsWithdrawn: [],
  };
  const { sent, request } = transport([() => Response.json(updated)]);
  const input = {
    artifactId,
    tabId: "main",
    sessionId: "session-1",
    idempotencyKey: "upd-1",
    expectedProgressSeq: 0,
    mutation: { kind: "intent" as const, intent: { label: "Escribiendo", reservationId: "b_intro" } },
  };
  assert.deepEqual(await apiOf(request).generationUpdate(input), updated);
  assert.deepEqual(sent, [
    {
      method: "POST",
      url: `${base}/api/v1/artifacts/a/generation/update`,
      body: {
        tabId: "main",
        sessionId: "session-1",
        idempotencyKey: "upd-1",
        expectedProgressSeq: 0,
        mutation: { kind: "intent", intent: { label: "Escribiendo", reservationId: "b_intro" } },
      },
      authorization: `Bearer ${token}`,
    },
  ]);
});

test("document_apply posts one batch carrying generation and returns stored plus generation verbatim", async () => {
  const ops: Parameters<ArtifactApi["documentApply"]>[0]["ops"] = [
    { op: "replace_block", blockId: "b_intro", markdown: "Contenido." },
  ];
  const applied = {
    artifactId,
    tabId: "main",
    baseSeq: 0,
    seq: 1,
    applied: 1,
    replayed: false,
    published: false,
    revisionId: null,
    publishedSeq: 0,
    publish: "pending",
    publishFailure: null,
    blocks: [{ id: "b_intro", line: 1, endLine: 1, hash: "h", rev: 1 }],
    deletedBlocks: [],
    notices: [],
    stored: true,
    generation: batch,
  };
  const { sent, request } = transport([() => Response.json(applied)]);
  const input: Parameters<ArtifactApi["documentApply"]>[0] = {
    artifactId,
    tabId: "main",
    baseSeq: 0,
    idempotencyKey: "batch-1",
    ops,
    generation: { sessionId: "session-1", nextIntent: { label: "Sigo", reservationId: "b_intro" }, close: false },
  };
  assert.deepEqual(await apiOf(request).documentApply(input), applied);
  assert.deepEqual(sent, [
    {
      method: "POST",
      url: `${base}/api/v1/artifacts/a/document/apply`,
      body: {
        tabId: "main",
        baseSeq: 0,
        idempotencyKey: "batch-1",
        ops,
        generation: { sessionId: "session-1", nextIntent: { label: "Sigo", reservationId: "b_intro" }, close: false },
      },
      authorization: `Bearer ${token}`,
    },
  ]);
});

test("document_apply without generation keeps the historical body shape", async () => {
  const { sent, request } = transport([
    () => Response.json({ artifactId, seq: 1, applied: 1, replayed: false, published: false }),
  ]);
  await apiOf(request).documentApply({
    artifactId,
    baseSeq: 0,
    idempotencyKey: "batch-2",
    ops: [{ op: "append_blocks", text: "Nota.\n" }],
  });
  assert.deepEqual(sent[0]?.body, {
    baseSeq: 0,
    idempotencyKey: "batch-2",
    ops: [{ op: "append_blocks", text: "Nota.\n" }],
  });
});

test("scene_apply forwards the generation block in the same request", async () => {
  const ops: Parameters<ArtifactApi["sceneApply"]>[0]["ops"] = [
    {
      op: "add_frame",
      frame: {
        id: "frm_12345678",
        name: "Home",
        x: 0,
        y: 0,
        w: 100,
        h: 80,
        html: "<!doctype html><html><body>Home</body></html>",
        mode: "fixed",
      },
    },
  ];
  const applied = { artifactId, baseSeq: 0, seq: 1, applied: 1, replayed: false, published: false };
  const { sent, request } = transport([() => Response.json(applied)]);
  const input: Parameters<ArtifactApi["sceneApply"]>[0] = {
    artifactId,
    baseSeq: 0,
    idempotencyKey: "scene-1",
    ops,
    generation: { sessionId: "session-1", close: true },
  };
  assert.deepEqual(await apiOf(request).sceneApply(input), applied);
  assert.deepEqual(sent, [
    {
      method: "POST",
      url: `${base}/api/v1/artifacts/a/scene/apply`,
      body: {
        baseSeq: 0,
        idempotencyKey: "scene-1",
        ops,
        generation: { sessionId: "session-1", close: true },
      },
      authorization: `Bearer ${token}`,
    },
  ]);
});

test("generation refusals stay typed and preserve unavailable, remaining and the snapshot", async () => {
  const refusal = {
    error: "generation_session_required",
    message: "generation_session_required",
    artifactId,
  };
  const invalid = {
    error: "invalid_operation",
    message: "reservation_withdrawn",
    artifactId,
    reservationId: "b_next",
    unavailable: [{ reservationId: "b_next", reason: "withdrawn" }],
    remaining: ["b_intro"],
    generation: snapshot,
  };
  const progress = { error: "conflict", message: "progress_seq_mismatch", currentProgressSeq: 3, retryable: true };
  const closed = { error: "generation_not_active", message: "generation_not_active" };
  const { sent, request } = transport([
    () => Response.json(refusal, { status: 400 }),
    () => Response.json(invalid, { status: 400 }),
    () => Response.json(progress, { status: 409 }),
    () => Response.json(closed, { status: 409 }),
  ]);
  const api = apiOf(request);
  assert.deepEqual(
    await refusalOf(
      api.documentApply({
        artifactId,
        baseSeq: 0,
        idempotencyKey: "missing",
        ops: [{ op: "replace_document", text: "x\n" }],
      }),
    ),
    refusal,
  );
  assert.deepEqual(
    await refusalOf(
      api.documentApply({
        artifactId,
        baseSeq: 0,
        idempotencyKey: "withdrawn",
        ops: [{ op: "replace_block", blockId: "b_next", markdown: "Tarde." }],
        generation: { sessionId: "session-1" },
      }),
    ),
    invalid,
  );
  assert.deepEqual(
    await refusalOf(
      api.generationUpdate({
        artifactId,
        idempotencyKey: "stale",
        expectedProgressSeq: 1,
        mutation: { kind: "activity", activity: "idle" },
      }),
    ),
    progress,
  );
  assert.deepEqual(
    await refusalOf(
      api.sceneApply({
        artifactId,
        baseSeq: 0,
        idempotencyKey: "scene-closed",
        ops: [],
        generation: { sessionId: "session-1" },
      }),
    ),
    closed,
  );
  assert.equal(sent.length, 4);
});

const byName = new Map(toolDefinitions.map((definition) => [definition.name, definition] as const));

test("the plugin declares the generation tools and document_apply with the shared fragments", () => {
  assert.deepEqual(
    ["generation_start", "generation_get", "generation_update", "document_apply"].filter((name) => !byName.has(name)),
    [],
  );
  const start = byName.get("generation_start");
  assert.ok(start);
  assert.deepEqual(start.properties, generationStartInputSchema.properties);
  assert.deepEqual(start.required, generationStartInputSchema.required);
  assert.deepEqual(start.required, ["title", "idempotencyKey"]);

  const get = byName.get("generation_get");
  assert.ok(get);
  assert.deepEqual(get.properties, generationGetInputSchema.properties);
  assert.deepEqual(get.required, ["artifactId"]);

  const update = byName.get("generation_update");
  assert.ok(update);
  assert.deepEqual(update.properties, generationUpdateInputSchema.properties);
  assert.deepEqual(update.required, ["artifactId", "idempotencyKey", "mutation"]);

  const apply = byName.get("document_apply");
  assert.ok(apply);
  assert.deepEqual(apply.properties, documentApplyInputSchema.properties);
  assert.deepEqual(apply.required, ["artifactId", "baseSeq", "idempotencyKey", "ops"]);

  const sceneApply = byName.get("scene_apply");
  assert.ok(sceneApply);
  assert.deepEqual(sceneApply.properties, sceneApplyInputSchema.properties);
  assert.ok(Object.hasOwn(sceneApply.properties, "generation"), "scene_apply advertises the generation block");
});

test("the progressive tool descriptions carry discovery, single-use and batch rules without a skill", () => {
  const start = byName.get("generation_start");
  const get = byName.get("generation_get");
  const update = byName.get("generation_update");
  const apply = byName.get("document_apply");
  const sceneApply = byName.get("scene_apply");
  assert.ok(start && get && update && apply && sceneApply);
  assert.match(start.description, /outline/);
  assert.match(start.description, /url/);
  assert.match(start.description, /right away/);
  assert.match(start.description, /single-use/);
  assert.match(start.description, /progressive/);
  assert.match(start.description, /required.*first creation/i);
  assert.match(start.description, /before drafting/i);
  assert.match(start.description, /never send \[\]/);
  assert.match(start.description, /never open the link yourself/i);
  assert.match(start.description, /plugin opens that link/i);
  assert.match(start.description, /never delegates opening/i);
  assert.match(get.description, /recover/);
  assert.match(get.description, /withdrawn/);
  assert.match(update.description, /idempotencyKey/);
  assert.match(update.description, /progress_seq_mismatch/);
  assert.match(update.description, /optional/i);
  assert.match(update.description, /append/i);
  assert.match(get.description, /withdrawn/);
  assert.match(apply.description, /replace_block/);
  assert.match(apply.description, /nextIntent/);
  assert.match(apply.description, /close/);
  assert.match(apply.description, /1\+2\+1/);
  assert.match(apply.description, /withdrawn/);
  assert.match(apply.description, /recreating or renaming/);
  assert.match(apply.description, /giant final batch/i);
  assert.match(sceneApply.description, /generation/);
  assert.match(sceneApply.description, /add_frame/);
  assert.match(sceneApply.description, /withdrawn/);
  assert.match(sceneApply.description, /giant final batch/i);
  assert.match(sceneApply.description, /never delegates opening/i);
  assert.match(sceneApply.description, /never open it yourself/i);
});

interface Recorded {
  operation: string;
  input: unknown;
}

function harness() {
  const stored = new Map<string, unknown>();
  const events: AssociationEvent[] = [];
  const calls: Recorded[] = [];
  const associations = new Associations(
    {
      get: async (key) => stored.get(key),
      set: async (key, value) => {
        stored.set(key, value);
      },
    },
    async (event) => {
      events.push(event);
    },
  );
  const record = <T>(operation: string, value: unknown, input: unknown): T => {
    calls.push({ operation, input });
    if (value instanceof Error) throw value;
    return value as T;
  };
  const api = {
    generationStart: async (input: unknown) => record("generationStart", snapshot, input),
    generationGet: async (input: unknown) => record("generationGet", snapshot, input),
    generationUpdate: async (input: unknown) =>
      record("generationUpdate", { ...snapshot, progressSeq: 1, replayed: false }, input),
    documentApply: async (input: unknown) =>
      record("documentApply", { artifactId, stored: true, generation: batch }, input),
    sceneApply: async (input: unknown) => record("sceneApply", { artifactId, stored: true, generation: batch }, input),
  };
  const auth = {
    api: async <T>(operation: (client: ArtifactApi) => Promise<T>): Promise<T> =>
      operation(api as unknown as ArtifactApi),
  };
  const context = { sessionID: "s", signal: new AbortController().signal };
  return { associations, events, calls, auth, context };
}

const generationOps = [{ op: "replace_block", blockId: "b_intro", markdown: "Contenido." }];

const dispatchCases = [
  [
    "generation_start",
    "generationStart",
    { title: "Informe", kind: "markdown", outline: [{ label: "Intro" }], idempotencyKey: "key-1" },
    snapshot,
  ],
  ["generation_get", "generationGet", { artifactId, tabId: "main" }, snapshot],
  [
    "generation_update",
    "generationUpdate",
    { artifactId, idempotencyKey: "upd-1", mutation: { kind: "activity", activity: "working" } },
    { ...snapshot, progressSeq: 1, replayed: false },
  ],
  [
    "document_apply",
    "documentApply",
    {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "batch-1",
      ops: generationOps,
      generation: { sessionId: "session-1", nextIntent: null, close: true },
    },
    { artifactId, stored: true, generation: batch },
  ],
  [
    "scene_apply",
    "sceneApply",
    {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "scene-1",
      ops: [],
      generation: { sessionId: "session-1", close: true },
    },
    { artifactId, stored: true, generation: batch },
  ],
] as const;

for (const [name, operation, input, reply] of dispatchCases)
  test(`dispatch routes ${name} to ${operation} and answers the reply verbatim`, async () => {
    const h = harness();
    assert.deepEqual(await executeArtifactTool(name, input, h.context, h.auth, h.associations), {
      content: JSON.stringify(reply),
    });
    assert.deepEqual(h.calls, [{ operation, input }]);
  });

test("generation_start records the created artifact association like a write; the other calls record nothing", async () => {
  const h = harness();
  await executeArtifactTool(
    "generation_start",
    { title: "Informe", kind: "markdown", outline: [{ label: "Intro" }], idempotencyKey: "key-1" },
    h.context,
    h.auth,
    h.associations,
  );
  assert.deepEqual(h.events, [{ sessionID: "s", artifactId, title: "Informe", kind: "markdown", action: "created" }]);
  assert.deepEqual(
    (await h.associations.list("s")).map((entry) => [entry.artifactId, entry.title, entry.kind, entry.action]),
    [[artifactId, "Informe", "markdown", "created"]],
  );
  const second = harness();
  await executeArtifactTool(
    "document_apply",
    { artifactId, baseSeq: 0, idempotencyKey: "batch-1", ops: generationOps, generation: { sessionId: "session-1" } },
    second.context,
    second.auth,
    second.associations,
  );
  assert.deepEqual(second.events, []);
  assert.deepEqual(await second.associations.list("s"), []);
});

test("dispatch returns a generation refusal body verbatim instead of throwing", async () => {
  const refusal = {
    error: "invalid_operation",
    message: "reservation_withdrawn",
    artifactId,
    unavailable: [{ reservationId: "b_next", reason: "withdrawn" }],
    remaining: ["b_intro"],
    generation: snapshot,
  };
  const h = harness();
  h.auth.api = async <T>(operation: (client: ArtifactApi) => Promise<T>): Promise<T> =>
    operation({
      documentApply: async () => {
        throw new ArtifactRefusal(refusal);
      },
    } as unknown as ArtifactApi);
  assert.deepEqual(
    await executeArtifactTool(
      "document_apply",
      {
        artifactId,
        baseSeq: 0,
        idempotencyKey: "batch-1",
        ops: generationOps,
        generation: { sessionId: "session-1" },
      },
      h.context,
      h.auth,
      h.associations,
    ),
    { content: JSON.stringify(refusal) },
  );
});

test("the progressive howto topic renames every served tool and leaves only unserved ones flagged", () => {
  const native = [...toolDefinitions.map((definition) => definition.name), "howto", "viewer_url"];
  const map = toolNameMap(native);
  assert.equal(map.artifact_generation_start, "artiflow_generation_start");
  assert.equal(map.artifact_generation_get, "artiflow_generation_get");
  assert.equal(map.artifact_generation_update, "artiflow_generation_update");
  assert.equal(map.document_apply, "artiflow_document_apply");
  const answer = JSON.parse(howtoAnswer("progressive", native).content) as { id: string; body: string };
  assert.equal(answer.id, "progressive");
  for (const name of [
    "artiflow_generation_start",
    "artiflow_generation_get",
    "artiflow_generation_update",
    "artiflow_document_apply",
    "artiflow_scene_apply",
  ])
    assert.ok(answer.body.includes(name), `progressive topic names ${name} as served`);
  assert.doesNotMatch(answer.body, /\bartifact_generation_(?:start|get|update)\b/);
  assert.doesNotMatch(answer.body, /(^|[^_a-z])document_apply\b/);
  const note = answer.body.slice(answer.body.indexOf("Tools named above that this plugin does not serve:"));
  assert.doesNotMatch(note, /`artiflow_generation_start`/);
  assert.doesNotMatch(note, /`artiflow_document_apply`/);
});
