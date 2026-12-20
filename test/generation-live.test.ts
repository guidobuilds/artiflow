import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import {
  GenerationLiveSseParser,
  GenerationLiveTracker,
  consumeGenerationLiveChunk,
  generationLiveReconnectDelay,
  generationLiveUrl,
  parseGenerationLiveEventData,
  parseGenerationLiveSnapshot,
  type GenerationLiveSnapshot,
} from "../apps/dashboard/src/generation-live.ts";
import { applyOperations } from "../apps/api/src/domain/documents/service.ts";
import { deliverGenerationDocument } from "../apps/api/src/domain/generation/delivery.ts";
import { readGenerationLiveSnapshot } from "../apps/api/src/domain/generation/live.ts";
import { startGeneration, type GenerationPorts } from "../apps/api/src/domain/generation/service.ts";
import type { GenerationResult } from "../apps/api/src/domain/generation/model.ts";
import { requiredScope } from "../apps/api/src/routes/v1/scopes.ts";
import { NOW, OWNER, createWorld } from "./generation-fakes.ts";

const valueOf = <T>(result: GenerationResult<T>, label: string): T => {
  assert.equal(result.ok, true, `${label}: ${result.ok ? "" : `${result.kind}/${result.reason}`}`);
  if (!result.ok) assert.fail("unreachable");
  return result.value;
};

const markdownSnapshot = (overrides: Partial<GenerationLiveSnapshot> = {}): GenerationLiveSnapshot => ({
  progressSeq: 2,
  shareableSeq: 1,
  generation: {
    sessionId: "session-1",
    artifactId: "artifact-1",
    tabId: "main",
    kind: "markdown",
    title: "Informe",
    status: "active",
    activity: "working",
    currentIntent: { label: "Escribiendo", reservationId: "b_12345678" },
    progressSeq: 2,
    shareableSeq: 1,
    reservations: [{ id: "b_12345678", label: "Intro", state: "pending" }],
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    lastActivityAt: NOW.toISOString(),
    closedAt: null,
  },
  shareable: {
    kind: "markdown",
    formatVersion: 1,
    text: "# Informe\n\n> [!pending] Intro\n",
    blocks: [
      {
        blockId: "b_aaaaaaaa",
        kind: "heading",
        ordinal: 0,
        line: 1,
        endLine: 1,
        hash: "1111111111111111",
        rev: 0,
        origin: "shared",
      },
    ],
  },
  ...overrides,
});

test("readGenerationLiveSnapshot returns only confirmed shareable content and public session fields", async () => {
  const world = createWorld();
  const started = valueOf(
    await startGeneration(world.ports, {
      ownerId: OWNER,
      idempotencyKey: "live-builder",
      kind: "markdown",
      title: "Live",
      outline: [{ label: "A" }, { label: "B" }],
    }),
    "start",
  );
  const [a, b] = started.reservations;
  assert.ok(a && b);
  const human = await applyOperations({
    store: world.ports.documents,
    artifactStore: world.ports.artifactStore,
    artifactId: started.artifactId,
    authorKind: "person",
    authorId: OWNER,
    baseSeq: 0,
    idempotencyKey: "live-human-private",
    ops: [{ op: "append_blocks", text: "PRIVADO HUMANO A" }],
    now: NOW,
  });
  assert.equal(human.ok, true);
  const delivered = await deliverGenerationDocument(
    { store: world.store, documents: world.ports.documents, artifactStore: world.ports.artifactStore },
    {
      artifactId: started.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 1,
      idempotencyKey: "live-deliver-b",
      ops: [{ op: "replace_block", blockId: b.id, markdown: "Contenido B compartido" }],
      generation: { sessionId: started.sessionId },
    },
  );
  assert.equal("ok" in delivered && delivered.ok, true);
  const live = valueOf(
    await readGenerationLiveSnapshot(world.ports as GenerationPorts, {
      artifactOwnerId: OWNER,
      artifactId: started.artifactId,
      tabId: "main",
    }),
    "live snapshot",
  );
  assert.equal(live.progressSeq, 1);
  assert.equal(live.shareableSeq, 1);
  assert.equal(live.generation?.status, "active");
  assert.equal(live.shareable?.kind, "markdown");
  if (live.shareable === null || live.shareable.kind !== "markdown") assert.fail("expected markdown shareable");
  assert.equal(live.shareable.text.includes("Contenido B compartido"), true);
  assert.equal(live.shareable.text.includes("PRIVADO HUMANO A"), false);
  assert.equal(live.shareable.text.includes("> [!pending] A"), true);
  assert.equal(live.generation !== null && "draftSeq" in live.generation, false);
  assert.equal(live.generation !== null && "publishedSeq" in live.generation, false);
  assert.equal(JSON.stringify(live).includes("PRIVADO HUMANO A"), false);
  const draft = await world.ports.documents.readDraft(started.artifactId, "main");
  assert.ok(draft);
  assert.equal((draft.state as { text: string }).text.includes("PRIVADO HUMANO A"), true);
});

test("parseGenerationLiveSnapshot validates markdown and canvas snapshots and rejects private or malformed shapes", () => {
  const valid = parseGenerationLiveSnapshot(markdownSnapshot());
  assert.equal(valid.ok, true);
  const canvas = markdownSnapshot({
    generation: {
      ...markdownSnapshot().generation!,
      kind: "canvas",
      title: "Canvas",
      reservations: [{ id: "frm_12345678", label: "Portada", state: "pending" }],
    },
    shareable: {
      kind: "canvas",
      scene: { formatVersion: 2, pages: [{ id: "page-1", name: "Page 1" }], frames: [] },
      frames: [],
    },
  });
  assert.equal(parseGenerationLiveSnapshot(canvas).ok, true);
  assert.equal(parseGenerationLiveSnapshot("nope").ok, false);
  assert.equal(parseGenerationLiveSnapshot({ ...markdownSnapshot(), progressSeq: -1 }).ok, false);
  assert.equal(
    parseGenerationLiveSnapshot({
      ...markdownSnapshot(),
      shareable: { kind: "markdown", formatVersion: 1, text: 3, blocks: [] },
    }).ok,
    false,
  );
  assert.equal(
    parseGenerationLiveSnapshot({ ...markdownSnapshot(), shareable: { kind: "canvas", scene: {}, frames: [] } }).ok,
    false,
  );
  const event = parseGenerationLiveEventData(JSON.stringify(markdownSnapshot()));
  assert.equal(event.ok, true);
  assert.equal(parseGenerationLiveEventData("{bad json").ok, false);
  assert.ok(generationLiveUrl("/events", { tabId: "main", after: 2 }).includes("after=2"));
  assert.ok(generationLiveReconnectDelay(0) >= 1);
  assert.ok(generationLiveReconnectDelay(99) <= 15_000);
});

test("SSE parser handles chunk boundaries, comments, ids and multiline data", () => {
  const parser = new GenerationLiveSseParser();
  assert.deepEqual(parser.push(": keepalive\n\n"), []);
  const chunk = 'id: 7\ndata: {"a":1}\nevent: message\n\nid: 8\ndata: line1\ndata: line2\n\n';
  const frames = parser.push(chunk.slice(0, 10));
  assert.deepEqual(frames, []);
  const rest = parser.push(chunk.slice(10));
  assert.deepEqual(frames, []);
  assert.equal(rest.length, 2);
  assert.equal(rest[0]?.id, "7");
  assert.equal(rest[0]?.data, '{"a":1}');
  assert.equal(rest[0]?.event, "message");
  assert.equal(rest[1]?.id, "8");
  assert.equal(rest[1]?.data, "line1\nline2");
  parser.reset();
});

test("GenerationLiveTracker accepts late joins, deduplicates, ignores stale events and reports gaps", () => {
  const tracker = new GenerationLiveTracker();
  const first = markdownSnapshot();
  const initial = tracker.accept(first);
  assert.deepEqual(
    [initial.accepted, initial.duplicate, initial.stale, initial.gap, initial.initial],
    [true, false, false, false, true],
  );
  assert.equal(initial.lastEventId, "2");
  const duplicate = tracker.accept(first);
  assert.deepEqual([duplicate.accepted, duplicate.duplicate, duplicate.stale], [false, true, false]);
  const advanced = tracker.accept({
    ...first,
    progressSeq: 3,
    generation: { ...first.generation!, progressSeq: 3 },
  });
  assert.deepEqual([advanced.accepted, advanced.gap, advanced.lastEventId], [true, false, "3"]);
  const jumped = tracker.accept({
    ...first,
    progressSeq: 6,
    generation: { ...first.generation!, progressSeq: 6 },
  });
  assert.deepEqual([jumped.accepted, jumped.gap, jumped.lastEventId], [true, true, "6"]);
  const stale = tracker.accept({
    ...first,
    progressSeq: 5,
    generation: { ...first.generation!, progressSeq: 5 },
  });
  assert.deepEqual([stale.accepted, stale.stale], [false, true]);
  const reconnect = new GenerationLiveTracker(3);
  const resync = reconnect.accept({
    ...first,
    progressSeq: 6,
    generation: { ...first.generation!, progressSeq: 6 },
  });
  assert.deepEqual([resync.accepted, resync.gap, resync.lastEventId], [true, true, "6"]);
  const same = reconnect.accept({
    ...first,
    progressSeq: 6,
    generation: { ...first.generation!, progressSeq: 6 },
  });
  assert.equal(same.duplicate, true);
  const afterSame = new GenerationLiveTracker("6").accept({
    ...first,
    progressSeq: 6,
    generation: { ...first.generation!, progressSeq: 6 },
  });
  assert.deepEqual([afterSame.accepted, afterSame.gap], [true, false]);
});

test("consumeGenerationLiveChunk notifies snapshot updates and parser errors", () => {
  const tracker = new GenerationLiveTracker();
  const parser = new GenerationLiveSseParser();
  const frame = (snapshot: GenerationLiveSnapshot) =>
    `id: ${snapshot.progressSeq}\ndata: ${JSON.stringify(snapshot)}\n\n`;
  const first = markdownSnapshot();
  const second = {
    ...first,
    progressSeq: 3,
    generation: { ...first.generation!, progressSeq: 3 },
  };
  const result = consumeGenerationLiveChunk(tracker, parser, frame(first) + frame(first) + frame(second));
  assert.equal(result.updates.length, 3);
  assert.deepEqual(
    result.updates.map((update) => [update.accepted, update.duplicate, update.gap]),
    [
      [true, false, false],
      [false, true, false],
      [true, false, false],
    ],
  );
  const bad = consumeGenerationLiveChunk(tracker, parser, "id: 9\ndata: {bad}\n\n");
  assert.deepEqual(bad.errors, ["event_data_not_json"]);
  assert.equal(bad.updates.length, 0);
});

test("v1 scope rules cover generation live and events routes", () => {
  const artifactId = randomUUID();
  assert.equal(requiredScope("GET", `/api/artifacts/${artifactId}/generation/live`), "artifacts:read");
  assert.equal(requiredScope("GET", `/api/artifacts/${artifactId}/generation/events`), "artifacts:read");
  assert.equal(requiredScope("POST", `/api/artifacts/${artifactId}/generation/live`), null);
  assert.equal(requiredScope("POST", `/api/artifacts/${artifactId}/generation/events`), null);
});

const announcementSnapshot = (overrides: Record<string, unknown> = {}): GenerationLiveSnapshot =>
  ({
    progressSeq: 0,
    shareableSeq: 0,
    generation: null,
    shareable: null,
    announcement: {
      announcementId: "ann_1",
      artifactId: "artifact-1",
      tabId: "main",
      kind: "canvas",
      target: { kind: "add-frame", pageId: "page-1", placement: { x: 0, y: 0, w: 390, h: 844 } },
      createdAt: NOW.toISOString(),
      expiresAt: new Date(NOW.getTime() + 30_000).toISOString(),
    },
    ...overrides,
  }) as unknown as GenerationLiveSnapshot;

test("parseGenerationLiveSnapshot accepts an announcement-only snapshot and rejects malformed announcements", () => {
  const parsed = parseGenerationLiveSnapshot(announcementSnapshot());
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.value.generation, null);
    assert.equal(parsed.value.shareable, null);
    assert.equal(parsed.value.announcement?.announcementId, "ann_1");
    assert.deepEqual(parsed.value.announcement?.target, {
      kind: "add-frame",
      pageId: "page-1",
      placement: { x: 0, y: 0, w: 390, h: 844 },
    });
  }
  const idle = parseGenerationLiveSnapshot({
    progressSeq: 0,
    shareableSeq: 0,
    generation: null,
    shareable: null,
    announcement: null,
  });
  assert.equal(idle.ok, true);
  const badTarget = parseGenerationLiveSnapshot(
    announcementSnapshot({
      announcement: {
        announcementId: "ann_1",
        artifactId: "artifact-1",
        tabId: "main",
        kind: "canvas",
        target: { kind: "add-frame", placement: { x: 0, y: 0, w: 0, h: 10 } },
        createdAt: NOW.toISOString(),
        expiresAt: NOW.toISOString(),
      },
    }),
  );
  assert.equal(badTarget.ok, false);
  const idless = parseGenerationLiveSnapshot(
    announcementSnapshot({
      announcement: {
        announcementId: "",
        artifactId: "artifact-1",
        tabId: "main",
        kind: "canvas",
        target: { kind: "edit-frame", frameId: "f1" },
        createdAt: NOW.toISOString(),
        expiresAt: NOW.toISOString(),
      },
    }),
  );
  assert.equal(idless.ok, false, "an announcement needs an id");
  const shareableWithNoSession = parseGenerationLiveSnapshot({
    ...announcementSnapshot(),
    shareable: { kind: "markdown", formatVersion: 1, text: "# A", blocks: [] },
  });
  assert.equal(shareableWithNoSession.ok, false, "an announcement-only snapshot carries no shareable");
  const sessionWithAnnouncement = parseGenerationLiveSnapshot({
    ...markdownSnapshot(),
    announcement: announcementSnapshot().announcement,
  });
  assert.equal(sessionWithAnnouncement.ok, true);
});

test("GenerationLiveTracker accepts an announcement appearing and clearing at the same progress sequence", () => {
  const tracker = new GenerationLiveTracker();
  const idle = {
    progressSeq: 0,
    shareableSeq: 0,
    generation: null,
    shareable: null,
    announcement: null,
  } satisfies GenerationLiveSnapshot;
  const first = tracker.accept(idle);
  assert.equal(first.initial, true);
  const announced = tracker.accept(announcementSnapshot());
  assert.deepEqual([announced.accepted, announced.duplicate, announced.gap], [true, false, false]);
  const duplicate = tracker.accept(announcementSnapshot());
  assert.equal(duplicate.duplicate, true);
  const cleared = tracker.accept(idle);
  assert.deepEqual([cleared.accepted, cleared.duplicate], [true, false]);
});

test("generation live refuses v2 and unknown markdown shareables typed without degrading them", async () => {
  const world = createWorld();
  const sessionOf = (id: string, formatVersion: number) => ({
    id,
    artifactId: `artifact-${id}`,
    ownerId: OWNER,
    tabId: "main",
    kind: "markdown" as const,
    title: "V2 generation",
    status: "active" as const,
    activity: "working" as const,
    currentIntent: null,
    reservations: [],
    progressSeq: 1,
    shareableSeq: 1,
    shareable: {
      kind: "markdown" as const,
      formatVersion,
      text: "# Documento v2",
      blocks: [],
    } as never,
    lastActivityAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    closedAt: null,
  });
  world.store.sessions.set("v2", sessionOf("v2", 2));
  world.store.sessions.set("v3", sessionOf("v3", 3));

  const v2 = await readGenerationLiveSnapshot(world.ports as GenerationPorts, {
    artifactOwnerId: OWNER,
    artifactId: "artifact-v2",
    tabId: "main",
  });
  assert.equal(v2.ok, false);
  if (!v2.ok) assert.deepEqual([v2.kind, v2.reason], ["validation", "version_mismatch"]);
  const unknown = await readGenerationLiveSnapshot(world.ports as GenerationPorts, {
    artifactOwnerId: OWNER,
    artifactId: "artifact-v3",
    tabId: "main",
  });
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.deepEqual([unknown.kind, unknown.reason], ["validation", "unsupported_document_version"]);
  assert.equal(JSON.stringify(v2).includes("# Documento v2"), false);
  assert.equal(JSON.stringify(unknown).includes("# Documento v2"), false);
});
